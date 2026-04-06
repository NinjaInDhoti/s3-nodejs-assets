const express = require("express");
const multer = require("multer");
const { uploadImage, getPresignedUrl, deleteImage } = require("../services/s3Service");
const { prisma } = require("../db");
const { authenticate } = require("../middleware/auth");

const router = express.Router();

// ---------------------------------------------------------------------------
// Multer config — memory storage, 5MB limit, images only
// ---------------------------------------------------------------------------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/gif", "image/webp"];
    if (!allowed.includes(file.mimetype)) {
      return cb(Object.assign(new Error("Only image files are allowed"), { status: 400 }), false);
    }
    cb(null, true);
  },
});

// ---------------------------------------------------------------------------
// POST /api/images/upload
// Upload a single image; returns DB record + S3 URL
// ---------------------------------------------------------------------------
router.post("/upload", authenticate, upload.single("image"), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No image file provided" });
    }

    const { folder = "uploads", alt, entityId, entityType } = req.body;

    const { s3Key, url, width, height, sizeBytes } = await uploadImage(
      req.file.buffer,
      req.file.mimetype,
      folder
    );

    const image = await prisma.image.create({
      data: {
        s3Key,
        folder,
        mimeType: "image/webp",
        sizeBytes,
        width,
        height,
        alt: alt || null,
        uploadedBy: req.user.id,
        entityId: entityId || null,
        entityType: entityType || null,
      },
    });

    res.status(201).json({ success: true, image: { ...image, url } });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /api/images/upload-many
// Upload up to 10 images in one request
// ---------------------------------------------------------------------------
router.post("/upload-many", authenticate, upload.array("images", 10), async (req, res, next) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: "No images provided" });
    }

    const { folder = "uploads", entityId, entityType } = req.body;

    const results = await Promise.all(
      req.files.map(async (file) => {
        const { s3Key, url, width, height, sizeBytes } = await uploadImage(
          file.buffer,
          file.mimetype,
          folder
        );
        const image = await prisma.image.create({
          data: {
            s3Key,
            folder,
            mimeType: "image/webp",
            sizeBytes,
            width,
            height,
            uploadedBy: req.user.id,
            entityId: entityId || null,
            entityType: entityType || null,
          },
        });
        return { ...image, url };
      })
    );

    res.status(201).json({ success: true, images: results, count: results.length });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /api/images/:id
// Fetch image record from DB
// ---------------------------------------------------------------------------
router.get("/:id", authenticate, async (req, res, next) => {
  try {
    const image = await prisma.image.findUnique({ where: { id: req.params.id } });
    if (!image) return res.status(404).json({ error: "Image not found" });

    // For private assets, always generate a fresh pre-signed URL
    const url = await getPresignedUrl(image.s3Key);
    res.json({ image: { ...image, url } });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /api/images/:id/url
// Generate a fresh pre-signed URL (for private assets)
// ---------------------------------------------------------------------------
router.get("/:id/url", authenticate, async (req, res, next) => {
  try {
    const image = await prisma.image.findUnique({ where: { id: req.params.id } });
    if (!image) return res.status(404).json({ error: "Image not found" });

    const expiresIn = parseInt(req.query.expiresIn) || 3600;
    const url = await getPresignedUrl(image.s3Key, expiresIn);

    res.json({ url, expiresIn, s3Key: image.s3Key });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /api/images/entity/:entityType/:entityId
// Fetch all images for a given entity
// ---------------------------------------------------------------------------
router.get("/entity/:entityType/:entityId", authenticate, async (req, res, next) => {
  try {
    const images = await prisma.image.findMany({
      where: {
        entityType: req.params.entityType,
        entityId: req.params.entityId,
      },
      orderBy: { createdAt: "asc" },
    });
    res.json({ images, count: images.length });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// DELETE /api/images/:id
// Delete from S3 and DB
// ---------------------------------------------------------------------------
router.delete("/:id", authenticate, async (req, res, next) => {
  try {
    const image = await prisma.image.findUnique({ where: { id: req.params.id } });
    if (!image) return res.status(404).json({ error: "Image not found" });

    // Delete from S3 first, then DB
    await deleteImage(image.s3Key);
    await prisma.image.delete({ where: { id: req.params.id } });

    res.json({ success: true, deleted: { id: req.params.id, s3Key: image.s3Key } });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
