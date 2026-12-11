import { animateEntrance } from "./pageIntro.js";

const GALLERY_BATCH_SIZE = 10;
// Matches the c_limit width used for thumbUrl in functions/getPhotos.js.
const GALLERY_THUMB_MAX_WIDTH = 600;

const escapeAttr = (value) =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");

const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const parseCaption = (title) => {
  const caption = String(title || "photo").trim();
  const match = caption.match(/^(.+),\s*(\d{4})$/);

  if (!match) {
    const locationSlug = caption
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

    return {
      caption,
      locationKey: locationSlug || "photo",
      locationLabel: caption,
      year: null,
    };
  }

  const place = match[1].trim();
  const year = match[2];
  const parts = place.split(",").map((part) => part.trim());
  const locationLabel =
    parts.length >= 2
      ? `${parts[0]} (${parts.slice(1).join(", ")})`
      : place;
  const locationKey = place
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  return {
    caption,
    locationKey: locationKey || "photo",
    locationLabel,
    year,
  };
};

const safeAreaBottom = () => {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;height:env(safe-area-inset-bottom,0px)";
  document.body.appendChild(probe);
  const height = probe.offsetHeight;
  probe.remove();
  return height;
};

// Keep the open lightbox inside the screen the user can actually see, and
// stop touch/wheel gestures from scrolling the page underneath it.
const bindLightboxToVisibleViewport = (grid) => {
  let locked = false;
  let scrollY = 0;
  let frame = 0;
  const safeBottom = safeAreaBottom();

  const place = () => {
    const viewport = window.visualViewport;
    const top = viewport ? viewport.offsetTop : 0;
    const height = viewport ? viewport.height : window.innerHeight;

    document.querySelectorAll(".lg-backdrop").forEach((el) => {
      el.style.top = `${top}px`;
      el.style.height = `${height}px`;
    });
    document.querySelectorAll(".lg-outer").forEach((el) => {
      el.style.top = `${top}px`;
      el.style.height = `${Math.max(height - safeBottom, 0)}px`;
    });
  };

  const schedulePlace = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(place);
  };

  const blockBackgroundScroll = (event) => {
    if (!locked) return;
    event.preventDefault();
  };

  const lock = () => {
    if (locked) return;
    const body = document.body;
    // Pin the border box before overflow:hidden drops the scrollbar. A
    // percentage width would grow to the new viewport and the masonry tiles,
    // which are also percentages, would widen and overlap.
    const width = body.getBoundingClientRect().width;
    scrollY = window.scrollY;
    locked = true;
    body.style.boxSizing = "border-box";
    body.style.width = `${width}px`;
    body.style.position = "fixed";
    body.style.top = `-${scrollY}px`;
    body.style.left = "0";
    document.documentElement.classList.add("lg-scroll-lock");
    place();
    window.visualViewport?.addEventListener("resize", schedulePlace);
    window.visualViewport?.addEventListener("scroll", schedulePlace);
    document.addEventListener("touchmove", blockBackgroundScroll, {
      passive: false,
    });
    document.addEventListener("wheel", blockBackgroundScroll, {
      passive: false,
    });
  };

  const unlock = () => {
    if (!locked) return;
    locked = false;
    cancelAnimationFrame(frame);
    window.visualViewport?.removeEventListener("resize", schedulePlace);
    window.visualViewport?.removeEventListener("scroll", schedulePlace);
    document.removeEventListener("touchmove", blockBackgroundScroll);
    document.removeEventListener("wheel", blockBackgroundScroll);
    document.querySelectorAll(".lg-backdrop, .lg-outer").forEach((el) => {
      el.style.top = "";
      el.style.height = "";
    });
    const body = document.body;
    body.style.boxSizing = "";
    body.style.position = "";
    body.style.top = "";
    body.style.left = "";
    body.style.width = "";
    document.documentElement.classList.remove("lg-scroll-lock");
    window.scrollTo(0, scrollY);
  };

  grid.addEventListener("lgBeforeOpen", lock);
  grid.addEventListener("lgAfterClose", unlock);
};

const getThumbSize = (photo) => {
  const width = Number(photo.width);
  const height = Number(photo.height);

  if (!width || !height || width < 0 || height < 0) return null;

  const scale = Math.min(1, GALLERY_THUMB_MAX_WIDTH / width);

  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
};

const parseCategory = (category) => {
  const label = String(category || "").trim();
  if (!label) return null;

  const key = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  if (!key) return null;

  return { key, label };
};

const buildCategoryIndex = (photos) => {
  const categories = new Map();

  photos.forEach((photo) => {
    const parsed = parseCategory(photo.category);
    if (parsed && !categories.has(parsed.key)) {
      categories.set(parsed.key, parsed.label);
    }
  });

  return [...categories.entries()]
    .sort(([, labelA], [, labelB]) => labelA.localeCompare(labelB))
    .map(([key, label]) => ({ key, label }));
};

const renderCategoryIndex = (categories) => {
  if (!categories.length) return "";

  return `
    <ul class="photo-index-list">
      ${categories
        .map(
          ({ key, label }) => `
            <li>
              <button
                class="photo-index-button"
                type="button"
                data-category="${escapeAttr(key)}"
              >${escapeHtml(label)}</button>
            </li>
          `,
        )
        .join("")}
    </ul>
  `;
};


async function init() {
  try {
    const response = await fetch("/.netlify/functions/getPhotos");
    const photos = await response.json();

    if (!response.ok) {
      throw new Error(
        photos.error || `Photo request failed with ${response.status}`,
      );
    }

    if (!Array.isArray(photos)) {
      throw new Error("Photo response was not an array");
    }

    const grid = document.querySelector(".grid");
    const loadMoreButton = document.getElementById("load-more-photos");
    const photoIndex = document.getElementById("photo-index");

    if (!grid) {
      throw new Error("Photo grid element was not found");
    }

    if (!window.imagesLoaded || !window.Isotope || !window.lightGallery) {
      throw new Error("Gallery layout libraries did not load");
    }

    const enrichedPhotos = photos.map((photo) => {
      const parsed = parseCaption(photo.title);
      const category = parseCategory(photo.category);

      return {
        ...photo,
        meta: {
          ...parsed,
          year: parsed.year || "Unknown",
          categoryKey: category?.key || "",
          categoryLabel: category?.label || "",
          thumbSize: getThumbSize(photo),
        },
      };
    });

    if (photoIndex) {
      const categories = buildCategoryIndex(enrichedPhotos);
      const showIndex = categories.length > 0;

      photoIndex.innerHTML = showIndex ? renderCategoryIndex(categories) : "";
      photoIndex.hidden = !showIndex;
      if (showIndex) {
        animateEntrance(photoIndex.querySelectorAll(".photo-index-button"));
      }
    }

    let visiblePhotoCount = Math.min(GALLERY_BATCH_SIZE, enrichedPhotos.length);
    let galleryLayout;
    let galleryLightbox;
    let activeFilter = "*";

    const getPhotosForCategory = (categoryKey) => {
      if (!categoryKey) {
        return enrichedPhotos.slice(0, visiblePhotoCount);
      }

      return enrichedPhotos.filter(
        (photo) => photo.meta.categoryKey === categoryKey,
      );
    };

    const getPhotoMarkup = (photo, { eager = false } = {}) => {
      const { caption, categoryKey, thumbSize } = photo.meta;
      const categoryAttr = categoryKey
        ? ` data-category="${escapeAttr(categoryKey)}"`
        : "";
      const loadingAttr = eager ? "" : ' loading="lazy"';
      // Intrinsic dimensions let the browser reserve the final height before
      // the image downloads, so masonry positions items once and never shifts.
      const sizeAttrs = thumbSize
        ? ` width="${thumbSize.width}" height="${thumbSize.height}"`
        : "";

      return `
        <a
          class="grid-item"
          data-src="${photo.fullUrl}"
          data-sub-html="${escapeAttr(caption)}"${categoryAttr}
        >
          <span class="grid-item-body">
            <img src="${photo.thumbUrl}"${sizeAttrs}${loadingAttr} decoding="async" alt="${escapeAttr(photo.alt || caption)}" />
            <span class="grid-item-caption">${escapeHtml(caption)}</span>
          </span>
        </a>
      `;
    };

    const getMasonryGutter = () =>
      window.matchMedia("(min-width: 900px)").matches ? 24 : 16;

    const createGalleryLayout = () =>
      new Isotope(grid, {
        itemSelector: ".grid-item",
        layoutMode: "masonry",
        masonry: { gutter: getMasonryGutter() },
        transitionDuration: 0,
      });

    // Catches cached images that finished before the load listener attached.
    const markImagesLoaded = () => {
      grid.querySelectorAll(".grid-item img").forEach((img) => {
        if (img.complete) img.classList.add("is-loaded");
      });
    };

    // Each image fades itself in on arrival; a failed image is still marked so
    // its alt text is not left invisible.
    grid.addEventListener(
      "load",
      (event) => {
        if (event.target.matches(".grid-item img")) {
          event.target.classList.add("is-loaded");
        }
      },
      true,
    );

    grid.addEventListener(
      "error",
      (event) => {
        if (event.target.matches(".grid-item img")) {
          event.target.classList.add("is-loaded");
        }
      },
      true,
    );

    // Photos Cloudinary reported without dimensions can only be measured once
    // they load, so correct the layout in a single pass when that happens.
    const relayoutOnLoad = (target, onDone) =>
      imagesLoaded(target, () => {
        galleryLayout?.layout();
        markImagesLoaded();
        onDone?.();
      });

    const rebuildGallery = (photos) =>
      new Promise((resolve) => {
        galleryLayout?.destroy();
        grid.style.height = "";
        grid.innerHTML = photos
          .map((photo) => getPhotoMarkup(photo, { eager: true }))
          .join("");

        galleryLayout = createGalleryLayout();
        galleryLightbox?.refresh();
        revealItems(grid.querySelectorAll(".grid-item"));
        relayoutOnLoad(grid, resolve);
      });

    const updateLoadMoreButton = () => {
      if (!loadMoreButton) return;

      const hasMorePhotos = visiblePhotoCount < enrichedPhotos.length;
      const show = hasMorePhotos && activeFilter === "*";
      const becameVisible = loadMoreButton.hidden && show;
      loadMoreButton.hidden = !show;
      loadMoreButton.disabled = false;
      if (!becameVisible) return;

      const count = grid.querySelectorAll(".grid-item-body").length;
      const gap = count > 1 ? Math.min(56, 400 / (count - 1)) : 0;
      animateEntrance([loadMoreButton], {
        startDelay: gap * Math.max(count - 1, 0),
      });
    };

    const revealItems = (items, startDelay = 0) => {
      const bodies = Array.from(items)
        .map((item) => item.querySelector(".grid-item-body") || item)
        .filter(Boolean);
      animateEntrance(bodies, { startDelay });
    };

    const setActiveIndexButton = (button) => {
      photoIndex
        ?.querySelectorAll(".photo-index-button.is-active")
        .forEach((item) => item.classList.remove("is-active"));

      button?.classList.add("is-active");
    };

    const applyFilter = async (categoryKey, button) => {
      activeFilter = categoryKey || "*";
      await rebuildGallery(getPhotosForCategory(categoryKey));
      setActiveIndexButton(button);
      updateLoadMoreButton();
    };

    const appendNextPhotos = () => {
      if (!galleryLayout || activeFilter !== "*") return;

      const nextPhotos = enrichedPhotos.slice(
        visiblePhotoCount,
        visiblePhotoCount + GALLERY_BATCH_SIZE,
      );
      if (!nextPhotos.length) return;

      if (loadMoreButton) {
        loadMoreButton.disabled = true;
      }

      grid.insertAdjacentHTML(
        "beforeend",
        nextPhotos.map((photo) => getPhotoMarkup(photo, { eager: true })).join(""),
      );
      visiblePhotoCount += nextPhotos.length;

      const newItems = Array.from(grid.querySelectorAll(".grid-item")).slice(
        -nextPhotos.length,
      );

      // `appended` places only the new items, leaving the existing ones put.
      galleryLayout.appended(newItems);
      galleryLightbox?.refresh();
      revealItems(newItems);
      updateLoadMoreButton();
      relayoutOnLoad(newItems);
    };

    grid.innerHTML = enrichedPhotos
      .slice(0, visiblePhotoCount)
      .map((photo) => getPhotoMarkup(photo))
      .join("");

    galleryLayout = createGalleryLayout();

    galleryLightbox = lightGallery(grid, {
      controls: true,
      counter: false,
      download: false,
      // The scroll lock above already freezes the page. lightGallery's own
      // scrollbar compensation adds padding and changes the gallery width.
      hideScrollbar: false,
      thumbnail: true,
      plugins: [lgThumbnail],
    });

    // lightGallery sizes itself to the layout viewport, which on mobile is
    // taller than the visible screen, so the thumbnail strip sits below the
    // fold. It also leaves the page scrollable on touch devices.
    bindLightboxToVisibleViewport(grid);

    photoIndex?.addEventListener("click", async (event) => {
      const button = event.target.closest(".photo-index-button");
      if (!button) return;

      const { category } = button.dataset;
      const isActive = button.classList.contains("is-active");

      await applyFilter(isActive ? null : category, isActive ? null : button);
    });

    const chipCount =
      photoIndex?.querySelectorAll(".photo-index-button").length ?? 0;
    const afterChips =
      chipCount > 1 ? Math.min(56, 400 / (chipCount - 1)) * (chipCount - 1) : 0;
    revealItems(grid.querySelectorAll(".grid-item"), afterChips);
    relayoutOnLoad(grid);

    loadMoreButton?.addEventListener("click", appendNextPhotos);
    updateLoadMoreButton();
  } catch (error) {
    console.error("Error loading Cloudinary photos:", error.message);
  }
}

init();
