require("dotenv").config();

const PHOTO_FOLDER = process.env.CLOUDINARY_PHOTO_FOLDER || "Portfolio";
const GALLERY_THUMB_TRANSFORM = "c_limit,w_600/q_auto/f_auto";
const GALLERY_FULL_TRANSFORM = "c_limit,w_2000/q_auto/f_auto";
const CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300",
  "Netlify-CDN-Cache-Control":
    "public, max-age=3600, stale-while-revalidate=86400",
};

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

const embeddedMetadataFor = async (photos, cloudName, auth) => {
  const concurrency = 20;
  const metadata = new Map();

  for (let index = 0; index < photos.length; index += concurrency) {
    const batch = photos.slice(index, index + concurrency);
    await Promise.all(
      batch.map(async (photo) => {
        const publicId = String(photo.public_id)
          .split("/")
          .map((part) => encodeURIComponent(part))
          .join("/");
        const resourceType = photo.resource_type || "image";
        const deliveryType = photo.type || "upload";
        const response = await fetch(
          `https://api.cloudinary.com/v1_1/${cloudName}/resources/${resourceType}/${deliveryType}/${publicId}?media_metadata=true`,
          { headers: { Authorization: auth } },
        );
        if (!response.ok) return;

        const body = await response.json();
        metadata.set(photo.public_id, body.media_metadata || {});
      }),
    );
  }

  return metadata;
};

const mapPhoto = (photo, cloudName, embeddedById) => {
  const custom = photo.context?.custom || photo.context;
  const embedded = embeddedById.get(photo.public_id) || photo.image_metadata;

  return {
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

exports.handler = async () => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    return {
      statusCode: 500,
      headers: { "Cache-Control": "no-store" },
      body: JSON.stringify({ error: "Missing Cloudinary configuration" }),
    };
  }

  try {
    const auth = `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`;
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
          max_results: 100,
          with_field: ["context", "image_metadata"],
        }),
      },
    );

    const data = await response.json();

    if (!response.ok) {
      return {
        statusCode: response.status,
        headers: { "Cache-Control": "no-store" },
        body: JSON.stringify({
          error: data.error?.message || "Cloudinary request failed",
        }),
      };
    }

    const resources = data.resources || [];
    const embeddedById = await embeddedMetadataFor(resources, cloudName, auth);
    const photos = resources.map((photo) =>
      mapPhoto(photo, cloudName, embeddedById),
    );

    return {
      statusCode: 200,
      headers: CACHE_HEADERS,
      body: JSON.stringify(photos),
    };
  } catch (error) {
    return {
      statusCode: 500,
      headers: { "Cache-Control": "no-store" },
      body: JSON.stringify({ error: error.message }),
    };
  }
};
