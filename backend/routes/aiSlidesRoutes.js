const express = require("express");
const router = express.Router();
const { auth, authorize } = require("../middleware/auth");
const { extractTextFromDocUrl } = require("../services/docTextService");
const { aiPost } = require("../services/aiAgentClient");

// POST /api/ai-slides/generate
// Dùng khi đang ở màn "Create course" (chưa có courseId trong Mongo)
// Frontend gửi: { docUrl, maxSlides }
router.post(
  "/generate",
  auth,
  authorize("admin", "instructor"),
  async (req, res) => {
    try {
      const { docUrl, maxSlides } = req.body || {};

      if (!docUrl) {
        return res.status(400).json({ message: "docUrl is required" });
      }

      const rawText = await extractTextFromDocUrl(docUrl);
      const lessonText = (rawText || "").trim();
      if (!lessonText) {
        return res
          .status(400)
          .json({ message: "No readable text extracted from document." });
      }

      const payload = {
        lesson_id: `temp-${Date.now()}`,
        lesson_title: "Temporary lesson",
        lesson_text: lessonText,
        num_slides: maxSlides || 10,
      };

      const resp = await aiPost("/generate-slides", payload, 60000);

      const slides = Array.isArray(resp.data?.slides)
        ? resp.data.slides
        : [];

      return res.json({ slides });
    } catch (err) {
      console.error("[aiSlidesRoutes] /generate error:", err.response?.data || err);
      return res
        .status(500)
        .json({ message: "Failed to generate slides with AI" });
    }
  }
);

module.exports = router;
