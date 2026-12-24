const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { auth } = require("../middleware/auth");
const Course = require("../models/Course");
const User = require("../models/User");
const { aiPost } = require("../services/aiAgentClient");
const { buildLessonText } = require("../services/ragIngestionService");
const { getHistory, saveHistory } = require("../services/jsonMemoryService");

function resolveLesson(course, lessonKey) {
  if (!course || !lessonKey || !Array.isArray(course.sections)) return null;
  const match = String(lessonKey).match(/^(\d+)-(\d+)$/);
  if (!match) return null;
  const secIdx = parseInt(match[1], 10);
  const lessonIdx = parseInt(match[2], 10);
  return course.sections[secIdx]?.lessons?.[lessonIdx] || null;
}

router.post("/", auth, async (req, res) => {
  try {
    const userId = req.userId;
    const {
      courseId,
      lessonKey,
      lessonTitle,
      userMessage,
      docUrl,
      aiSlides,
    } = req.body || {};

    if (!courseId || !lessonKey || !userMessage?.trim()) {
      return res.status(400).json({ message: "courseId, lessonKey, and userMessage are required." });
    }

    const history = await getHistory(userId, courseId, lessonKey);

    // Fast path: check if this lesson was already eagerly indexed on admin approval
    let isPreIndexed = false;
    let storedLesson = null;
    if (mongoose.Types.ObjectId.isValid(courseId)) {
      const course = await Course.findById(courseId).select("sections").lean();
      storedLesson = resolveLesson(course, lessonKey);
      isPreIndexed = storedLesson?.ragStatus === "ready";
    }

    // Skip downloading & extracting the document when ChromaDB vectors are already ready
    let lessonText = "";
    if (!isPreIndexed) {
      lessonText = await buildLessonText({
        docUrl: docUrl || storedLesson?.contentUrl || storedLesson?.originalDocUrl || null,
        aiSlides:
          Array.isArray(aiSlides) && aiSlides.length > 0
            ? aiSlides
            : storedLesson?.aiSlides || [],
      });
    }

    const agentResp = await aiPost(
      "/lesson-chat",
      {
        lesson_id: `${courseId}_${lessonKey}`,
        lesson_text: lessonText,
        history,
        user_message: userMessage,
        lesson_title: lessonTitle || storedLesson?.title || "",
      },
      30000
    );

    const { answer } = agentResp.data || {};
    if (!answer) {
      return res.status(500).json({ message: "AI Agent did not return an answer." });
    }

    history.push({ role: "user", content: userMessage });
    history.push({ role: "assistant", content: answer });
    await saveHistory(userId, courseId, lessonKey, history);

    User.findByIdAndUpdate(userId, { $inc: { aiInteractionCount: 1 } }).catch(() => {});

    return res.json({ answer, ragCached: isPreIndexed });
  } catch (err) {
    console.error("[LessonChat] Error:", err.response?.data || err.message);
    return res.status(500).json({ message: "Chat failed", error: err.message });
  }
});

module.exports = router;
