require("dotenv").config();

const PHOTO_FOLDER = process.env.CLOUDINARY_PHOTO_FOLDER || "Portfolio";
const GALLERY_THUMB_TRANSFORM = "c_limit,w_600/q_auto/f_auto";
const GALLERY_FULL_TRANSFORM = "c_limit,w_2000/q_auto/f_auto";
const LIBRARY_PAGE_SIZE = 100;
const MAX_METADATA_IDS = 20;
const DELIVERY_TYPES = new Set(["upload", "private", "authenticated"]);
const CURSOR_PATTERN = /^[A-Za-z0-9+/=_-]{1,512}$/;
const CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300",
  "Netlify-CDN-Cache-Control":
    "public, max-age=3600, stale-while-revalidate=86400",
};
const NO_STORE = { "Cache-Control": "no-store" };

const getContextValue = (custom, ...keys) => {
  if (!custom) return "";

  for (const key of keys) {
    const value = custom[key];
    if (value != null && String(value).trim()) {
      return String(value).trim();
    }
  }

  const wanted = new Set(keys.map((key) => key.toLowerCase()));
  for (const [key, value] of Object.entries(custom)) {
    if (wanted.has(key.toLowerCase()) && value != null && String(value).trim()) {
      return String(value).trim();
    }
  }

  return "";
};

const metadataValue = (metadata, ...keys) => {
  if (!metadata || typeof metadata !== "object") return "";

  const entries = Object.entries(metadata);
  const wanted = new Map(keys.map((key) => [key.toLowerCase(), key]));

  for (const [key, value] of entries) {
    if (!wanted.has(key.toLowerCase())) continue;
    if (value != null && String(value).trim()) return String(value).trim();
  }

  return "";
};

const cameraLabel = (metadata) =>
  metadataValue(metadata, "Model") || metadataValue(metadata, "Make");

const takenOnLabel = (metadata) => {
  const raw = metadataValue(
    metadata,
    "DateTimeOriginal",
    "CreateDate",
    "DateTime",
    "DateTimeDigitized",
  );
  const match = raw.match(/^(\d{4}):(\d{2}):(\d{2})/);
  if (!match) return "";

  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) return "";

  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
};

const isPublicId = (id) =>
  typeof id === "string" &&
  id.length > 0 &&
  id.length <= 400 &&
  !id.includes("..") &&
  !/[?#\\]/.test(id);

const readMetadataAssets = (event) => {
  const raw = event.queryStringParameters?.shots;
  if (!raw) return [];

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  return parsed.slice(0, MAX_METADATA_IDS).flatMap((asset) => {
    const id = asset?.id;
    if (!isPublicId(id)) return [];
    const delivery = asset.delivery;
    return [
      {
        id,
        deliveryType: DELIVERY_TYPES.has(delivery) ? delivery : "upload",
      },
    ];
  });
};

// Camera and date live on each asset, not in the search index. The lightbox
// asks for the open photo instead of loading this for the whole library.
const shotMetadataFor = async (assets, cloudName, auth) => {
  let complete = true;
  const shots = await Promise.all(
    assets.map(async (asset) => {
      const publicId = asset.id
        .split("/")
        .map((part) => encodeURIComponent(part))
        .join("/");
      const empty = { id: asset.id, camera: "", takenOn: "" };

      try {
        const response = await fetch(
          `https://api.cloudinary.com/v1_1/${cloudName}/resources/image/${asset.deliveryType}/${publicId}?media_metadata=true`,
          { headers: { Authorization: auth } },
        );
        if (!response.ok) {
          complete = false;
          return empty;
        }

        const body = await response.json();
        const embedded = body.media_metadata || {};
        return {
          id: asset.id,
          camera: cameraLabel(embedded),
          takenOn: takenOnLabel(embedded),
        };
      } catch {
        complete = false;
        return empty;
      }
    }),
  );

  return { shots, complete };
};

const mapPhoto = (photo, cloudName) => {
  const custom = photo.context?.custom || photo.context;
  const embedded = photo.image_metadata;

  return {
    id: photo.public_id,
    deliveryType: photo.type || "upload",
    fullUrl: `https://res.cloudinary.com/${cloudName}/image/upload/${GALLERY_FULL_TRANSFORM}/${photo.public_id}`,
    thumbUrl: `https://res.cloudinary.com/${cloudName}/image/upload/${GALLERY_THUMB_TRANSFORM}/${photo.public_id}`,
    width: photo.width,
    height: photo.height,
    title:
      getContextValue(custom, "caption") ||
      photo.display_name ||
      photo.public_id,
    alt:
      getContextValue(custom, "alt") ||
      photo.display_name ||
      photo.public_id,
    category: getContextValue(custom, "category", "Category"),
    camera: cameraLabel(embedded),
    takenOn: takenOnLabel(embedded),
  };
};

const jsonResponse = (statusCode, body, headers = NO_STORE) => ({
  statusCode,
  headers,
  body: JSON.stringify(body),
});

const cloudinaryAuth = () => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) return null;

  return {
    cloudName,
    auth: `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`,
  };
};

const libraryPage = async (cursor, cloudName, auth) => {
  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${cloudName}/resources/search`,
    {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        expression: `asset_folder="${PHOTO_FOLDER.replaceAll('"', '\\"')}" AND resource_type:image`,
        sort_by: [{ created_at: "desc" }],
        max_results: LIBRARY_PAGE_SIZE,
        with_field: ["context"],
        ...(cursor ? { next_cursor: cursor } : {}),
      }),
    },
  );

  const data = await response.json();

  if (!response.ok) {
    return jsonResponse(response.status, {
      error: data.error?.message || "Cloudinary request failed",
    });
  }

  const photos = (data.resources || []).map((photo) => mapPhoto(photo, cloudName));

  return jsonResponse(
    200,
    { photos, nextCursor: data.next_cursor || "" },
    CACHE_HEADERS,
  );
};

const metadataPage = async (assets, cloudName, auth) => {
  const { shots, complete } = await shotMetadataFor(assets, cloudName, auth);
  return jsonResponse(200, shots, complete ? CACHE_HEADERS : NO_STORE);
};

exports.handler = async (event) => {
  const credentials = cloudinaryAuth();
  if (!credentials) {
    return jsonResponse(500, { error: "Missing Cloudinary configuration" });
  }

  const { cloudName, auth } = credentials;
  const shotsQuery = event.queryStringParameters?.shots;

  try {
    if (shotsQuery) {
      const assets = readMetadataAssets(event);
      if (!assets.length) {
        return jsonResponse(400, { error: "Invalid shot request" });
      }
      return await metadataPage(assets, cloudName, auth);
    }

    const cursor = event.queryStringParameters?.cursor || "";
    if (cursor && !CURSOR_PATTERN.test(cursor)) {
      return jsonResponse(400, { error: "Invalid page cursor" });
    }

    return await libraryPage(cursor, cloudName, auth);
  } catch (error) {
    return jsonResponse(500, { error: error.message });
  }
};
