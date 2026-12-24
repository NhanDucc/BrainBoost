const express = require("express");
const router = express.Router();
const { auth, authorize } = require("../middleware/auth");
const {
  createCourse, getCourse, updateCourse, listCourses, listPublicCourses,
  getPublicCourseById, deleteCourse, generateLessonSlides, createLearningPath, markLessonProgress,
  getAdminCourses, reviewCourse, archiveCourse, createDraftClone, checkEnrollment,
  enrollCourse, getMyEnrolledCourses, reindexCourseRag,
} = require("../controllers/courseController");
const { uploadDoc, toCloudinaryDoc } = require("../middleware/uploadDoc");

// POST /api/courses/upload-doc
router.post(
  "/upload-doc",
  auth,
  authorize("admin", "instructor"),
  (req, res, next) => {
    console.log(">>> /api/courses/upload-doc hit");
    next();
  },
  uploadDoc.single("file"),
  toCloudinaryDoc("BB_lecture_docs"),
  (req, res) => {
    return res.json({
      url: req.fileUrl,
      publicId: req.cloudinaryPublicId,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
    });
  }
);

// error handler riêng cho upload-doc (MULTER / CLOUDINARY)
router.use((err, req, res, next) => {
  if (req.path === "/upload-doc") {
    console.error("Upload-doc error:", err);
    return res.status(400).json({
      message: err.message || "Upload doc failed",
    });
  }
  next(err);
});

// --- AI slide generation for a lesson ---
// POST /api/courses/:courseId/sections/:secIndex/lessons/:lessonIndex/gen-slides
router.post(
  "/:courseId/sections/:secIndex/lessons/:lessonIndex/gen-slides",
  auth,
  authorize("admin", "instructor"),
  generateLessonSlides
);

// Lightweight in-memory rate limit for public AI learning path advisor (10 req / 10 min per IP)
const pathBuckets = new Map();
const learningPathRateLimit = (req, res, next) => {
  const key = req.ip || "unknown";
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const max = 10;
  const entry = pathBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    pathBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return next();
  }
  if (entry.count >= max) {
    return res.status(429).json({ message: "Too many learning path requests. Please try again later." });
  }
  entry.count += 1;
  return next();
};

// --- Public routes ---
router.get("/public", listPublicCourses);
router.get("/public/:id", getPublicCourseById);
router.post('/learning-path', learningPathRateLimit, createLearningPath);

// --- Admin routes ---
router.get("/admin/list", auth, authorize("admin"), getAdminCourses);
router.patch("/admin/:id/review", auth, authorize("admin"), reviewCourse);
router.post("/admin/:id/reindex-rag", auth, authorize("admin"), reindexCourseRag);

// --- Private routes ---
router.get("/enrolled", auth, getMyEnrolledCourses);
router.get("/", auth, listCourses);
router.post("/", auth, authorize("admin", "instructor"), createCourse);
router.get("/:id", auth, getCourse);
router.patch("/:id", auth, authorize("admin", "instructor"), updateCourse);
router.delete("/:id", auth, authorize("admin", "instructor"), deleteCourse);
router.post("/:id/progress", auth, markLessonProgress);
router.patch("/:id/archive", auth, authorize("instructor"), archiveCourse);
router.post("/:id/clone", auth, authorize("instructor"), createDraftClone);
router.get("/:id/check-enrollment", auth, checkEnrollment);
router.post("/:id/enroll", auth, enrollCourse);

module.exports = router;