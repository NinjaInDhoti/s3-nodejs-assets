const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const sharp = require("sharp");
const { v4: uuidv4 } = require("uuid");

// ---------------------------------------------------------------------------
// S3 Client — credentials auto-loaded from:
//   1. IAM Role (EC2/ECS/Lambda) — recommended for production
//   2. AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY env vars — for local dev
// ---------------------------------------------------------------------------
const s3 = new S3Client({
  region: process.env.AWS_REGION || "ap-south-1",
});

const BUCKET = process.env.S3_BUCKET_NAME;

if (!BUCKET) {
  throw new Error("S3_BUCKET_NAME environment variable is required");
}

// ---------------------------------------------------------------------------
// uploadImage
// Resizes, converts to WebP, and uploads to S3.
// Returns the s3Key and the bucket URL.
// ---------------------------------------------------------------------------
async function uploadImage(fileBuffer, mimeType, folder = "uploads") {
  // Validate magic bytes for common image formats
  validateImageBuffer(fileBuffer, mimeType);

  // Optimize: resize to max 1200px wide, convert to WebP
  const optimized = await sharp(fileBuffer)
    .resize({ width: 1200, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();

  const metadata = await sharp(optimized).metadata();
  const s3Key = `${folder}/${uuidv4()}.webp`;

  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: s3Key,
      Body: optimized,
      ContentType: "image/webp",
      // NOTE: Do NOT set ACL: 'public-read' here.
      // Access is controlled by the bucket policy (Referer condition).
      Metadata: {
        originalMime: mimeType,
        uploadedAt: new Date().toISOString(),
      },
    })
  );

  const url = buildBucketUrl(s3Key);

  return {
    s3Key,
    url,
    width: metadata.width,
    height: metadata.height,
    sizeBytes: optimized.length,
  };
}

// ---------------------------------------------------------------------------
// getPresignedUrl
// Generates a short-lived signed URL for private/user-specific assets.
// ---------------------------------------------------------------------------
async function getPresignedUrl(s3Key, expiresInSeconds = 3600) {
  const command = new GetObjectCommand({ Bucket: BUCKET, Key: s3Key });
  return getSignedUrl(s3, command, { expiresIn: expiresInSeconds });
}

// ---------------------------------------------------------------------------
// deleteImage
// Removes the object from S3.
// ---------------------------------------------------------------------------
async function deleteImage(s3Key) {
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: s3Key }));
}

// ---------------------------------------------------------------------------
// imageExists
// Head-check to verify the object exists without downloading it.
// ---------------------------------------------------------------------------
async function imageExists(s3Key) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: s3Key }));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function buildBucketUrl(s3Key) {
  const region = process.env.AWS_REGION || "ap-south-1";
  return `https://${BUCKET}.s3.${region}.amazonaws.com/${s3Key}`;
}

/**
 * Validate the first bytes (magic bytes) of the buffer
 * to prevent MIME-type spoofing attacks (e.g. a JS file with .jpg extension).
 */
function validateImageBuffer(buffer, declaredMime) {
  const allowed = ["image/jpeg", "image/png", "image/gif", "image/webp"];
  if (!allowed.includes(declaredMime)) {
    throw Object.assign(new Error("Unsupported image type"), { status: 400 });
  }

  // Magic byte signatures
  const signatures = {
    "image/jpeg": [0xff, 0xd8, 0xff],
    "image/png": [0x89, 0x50, 0x4e, 0x47],
    "image/gif": [0x47, 0x49, 0x46],
    "image/webp": [0x52, 0x49, 0x46, 0x46],
  };

  const sig = signatures[declaredMime];
  for (let i = 0; i < sig.length; i++) {
    if (buffer[i] !== sig[i]) {
      throw Object.assign(
        new Error("File content does not match declared MIME type"),
        { status: 400 }
      );
    }
  }
}

module.exports = { uploadImage, getPresignedUrl, deleteImage, imageExists };
