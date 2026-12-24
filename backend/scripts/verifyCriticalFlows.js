/**
 * Critical-flow smoke tests for BrainBoost backend (Phase 4.6).
 * Uses in-memory stubs for Mongoose/AI calls so no production data is touched.
 * Run: node scripts/verifyCriticalFlows.js
 */
const assert = require("assert");
const mongoose = require("mongoose");
const Module = require("module");

// Stub external side-effect services before loading controllers/routes
const aiCalls = [];
let extractCalled = false;

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.endsWith("aiAgentClient")) {
    return {
      aiPost: async (path, payload) => {
        aiCalls.push({ path, payload });
        if (path === "/lesson-chat") return { data: { answer: "Stubbed tutor answer" } };
        if (path === "/ingest-lesson") return { data: { chunk_count: 2, flashcards: [] } };
        return { data: {} };
      },
      aiDelete: async () => ({ data: { deleted: true } }),
    };
  }
  if (request.endsWith("docTextService")) {
    return {
      extractTextFromDocUrl: async () => {
        extractCalled = true;
        throw new Error("Should not download doc when ragStatus === ready");
      },
    };
  }
  if (request.endsWith("jsonMemoryService")) {
    return {
      getHistory: async () => [],
      saveHistory: async (u, c, l, history) => {
        savedHistory = history;
      },
    };
  }
  if (request.endsWith("badgeService")) {
    return { badgeEvents: { emit: () => {} } };
  }
  return origLoad.apply(this, arguments);
};

let savedHistory = [];

const User = require("../models/User");
const Test = require("../models/Test");
const TestResult = require("../models/TestResult");
const Course = require("../models/Course");
const PendingRegistration = require("../models/PendingRegistration");
const testController = require("../controllers/testController");
const adminRoutes = require("../routes/adminRoutes");
const adminInstructorRoutes = require("../routes/adminInstructorRoutes");
const lessonChatRouter = require("../routes/lessonChatRoutes");

const mockRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (data) => {
    res.body = data;
    return res;
  };
  return res;
};

async function run() {
  const fakeTestId = new mongoose.Types.ObjectId().toString();
  const fakeStudentId = new mongoose.Types.ObjectId().toString();
  const otherStudentId = new mongoose.Types.ObjectId().toString();
  const fakeResultId = new mongoose.Types.ObjectId().toString();
  const fakeCourseId = new mongoose.Types.ObjectId().toString();

  // Check 1: submitTest recomputes scores server-side & ignores tampered totals
  const storedTest = {
    _id: fakeTestId,
    title: "Algebra Check",
    subject: "Mathematics",
    grade: "Grade 10",
    visibility: "published",
    questions: [
      { _id: "q1", type: "mcq", stem: "1+1=?", options: ["1", "2"], correctIndex: 1, points: 2, explanation: "Basic math" },
      { _id: "q2", type: "boolean", stem: "2>5?", correctBool: false, points: 2, explanation: "False" },
      { _id: "q3", type: "short_answer", stem: "Capital of VN?", modelAnswer: "Hanoi", points: 1 },
    ],
  };

  let createdResult = null;
  const origTestFindOne = Test.findOne;
  const origResultAggregate = TestResult.aggregate;
  const origResultCreate = TestResult.create;
  const origResultFindById = TestResult.findById;
  const origCourseFindById = Course.findById;
  const origUserUpdate = User.findByIdAndUpdate;

  let aiCountInc = 0;
  User.findByIdAndUpdate = async (_id, update) => {
    if (update?.$inc?.aiInteractionCount) aiCountInc += update.$inc.aiInteractionCount;
    return {};
  };

  try {
    Test.findOne = () => ({ lean: async () => storedTest });
    TestResult.aggregate = async () => [];
    TestResult.create = async (doc) => {
      createdResult = { _id: fakeResultId, ...doc };
      return createdResult;
    };

    const submitRes = mockRes();
    await testController.submitTest(
      {
        userId: fakeStudentId,
        body: {
          testId: fakeTestId,
          timeSpent: 120,
          answers: [
            { questionId: "q1", type: "mcq", studentAnswer: 0 }, // wrong (correctIndex is 1)
            { questionId: "q2", type: "boolean", studentAnswer: 1 }, // correct (correctBool=false -> 1)
            { questionId: "q3", type: "short_answer", studentAnswer: "hanoi" }, // correct
          ],
          resultSummary: { correctCount: 99, gradableTotal: 99, percent: 100 },
          totalScore: 999,
          finalPercent: 100,
        },
      },
      submitRes
    );

    assert.strictEqual(submitRes.statusCode, 201, "submitTest should return 201");
    assert.strictEqual(createdResult.totalScore, 2, "Server must recompute totalScore (0+1+1=2), ignoring tampered 999");
    assert.strictEqual(createdResult.maxScore, 3, "Server must compute maxScore=3");
    assert.strictEqual(createdResult.finalPercent, 67, "Server must compute finalPercent=67");
    console.log("PASS [1] submitTest recomputes scores server-side & ignores tampered totals");

    // Check 2: getPublicTestById omits answer keys and returns 404 for drafts/unpublished
    Test.findOne = (query) => {
      assert.strictEqual(query.visibility, "published", "getPublicTestById must filter visibility=published");
      return {
        lean: async () => null,
      };
    };
    const draftRes = mockRes();
    await testController.getPublicTestById({ params: { id: fakeTestId } }, draftRes);
    assert.strictEqual(draftRes.statusCode, 404, "Draft test must return 404");

    Test.findOne = () => ({
      lean: async () => storedTest,
    });
    const pubRes = mockRes();
    await testController.getPublicTestById({ params: { id: fakeTestId } }, pubRes);
    assert.strictEqual(pubRes.statusCode, 200, "Published test must return 200");
    for (const q of pubRes.body.questions) {
      for (const secret of ["correctIndex", "correctBool", "modelAnswer", "rubric", "explanation"]) {
        assert.strictEqual(secret in q, false, `Public test leaked secret field: ${secret}`);
      }
    }
    console.log("PASS [2] getPublicTestById strips answer keys and returns 404 for drafts");

    // Check 3: Cross-user updateEssayGrade returns 403
    TestResult.findById = () => ({
      populate: async () => ({
        _id: fakeResultId,
        student: fakeStudentId,
        test: storedTest,
        answers: [{ type: "essay", studentAnswer: "hi" }],
      }),
    });
    const crossRes = mockRes();
    await testController.updateEssayGrade(
      {
        userId: otherStudentId,
        userRole: "student",
        body: { resultId: fakeResultId, questionIdx: 1, aiData: { score: 10 } },
      },
      crossRes
    );
    assert.strictEqual(crossRes.statusCode, 403, "Cross-user updateEssayGrade must return 403");
    console.log("PASS [3] Cross-user updateEssayGrade returns 403");

    // Check 4: lessonChat fast path skips doc download when ragStatus === 'ready', saves role='assistant', increments aiInteractionCount
    Course.findById = () => ({
      select: () => ({
        lean: async () => ({
          sections: [
            {
              lessons: [
                {
                  title: "Quadratics",
                  ragStatus: "ready",
                  contentUrl: "https://res.cloudinary.com/demo/raw/upload/doc.pdf",
                },
              ],
            },
          ],
        }),
      }),
    });

    const postLayer = lessonChatRouter.stack.find((l) => l.route?.path === "/" && l.route.methods.post);
    const handler = postLayer.route.stack[postLayer.route.stack.length - 1].handle;
    const chatRes = mockRes();
    await handler(
      {
        userId: fakeStudentId,
        body: { courseId: fakeCourseId, lessonKey: "0-0", userMessage: "Explain vertex?" },
      },
      chatRes
    );

    assert.strictEqual(chatRes.statusCode, 200, "lesson-chat fast path should return 200");
    assert.strictEqual(chatRes.body.ragCached, true, "lesson-chat should report ragCached=true");
    assert.strictEqual(extractCalled, false, "lesson-chat must skip extractTextFromDocUrl when ragStatus=ready");
    assert.strictEqual(aiCalls[0]?.payload?.lesson_text, "", "lesson-chat must send empty lesson_text on fast path");
    assert.strictEqual(savedHistory[1]?.role, "assistant", "lesson-chat must persist role='assistant'");
    assert.strictEqual(aiCountInc, 1, "lesson-chat must atomically increment aiInteractionCount");
    console.log("PASS [4] lesson-chat fast path skips download, uses role='assistant', increments aiInteractionCount");

    // Check 5: Route consolidation & User email index deduplication
    const dupAdminAppRoutes = adminRoutes.stack.filter((l) => l.route?.path?.includes("instructors/applications"));
    assert.strictEqual(dupAdminAppRoutes.length, 0, "adminRoutes must not duplicate instructor application routes");
    const canonicalPatch = adminInstructorRoutes.stack.filter(
      (l) => l.route?.path === "/applications/:id/approve" && l.route.methods.patch
    );
    assert.strictEqual(canonicalPatch.length, 1, "adminInstructorRoutes must own PATCH /applications/:id/approve");

    const userIndexes = User.schema.indexes().filter(([keys]) => keys.email === 1);
    assert.strictEqual(userIndexes.length, 1, "User schema should have exactly 1 email index (from field unique:true)");
    console.log("PASS [5] Instructor application routes consolidated & User duplicate email index removed");

    // Check 6: PendingRegistration schema persists OTP + TTL index
    const pendingPaths = Object.keys(PendingRegistration.schema.paths);
    for (const field of ["fullname", "email", "password", "otp", "expiresAt"]) {
      assert.ok(pendingPaths.includes(field), `PendingRegistration missing field: ${field}`);
    }
    const ttlIndex = PendingRegistration.schema
      .indexes()
      .find(([keys, opts]) => keys.expiresAt === 1 && opts?.expireAfterSeconds === 0);
    assert.ok(ttlIndex, "PendingRegistration must define TTL index on expiresAt");
    console.log("PASS [6] PendingRegistration schema defines OTP fields + TTL index");
  } finally {
    Test.findOne = origTestFindOne;
    TestResult.aggregate = origResultAggregate;
    TestResult.create = origResultCreate;
    TestResult.findById = origResultFindById;
    Course.findById = origCourseFindById;
    User.findByIdAndUpdate = origUserUpdate;
    Module._load = origLoad;
  }
}

run()
  .then(() => {
    console.log("\nALL 6 BACKEND CRITICAL-FLOW SMOKE CHECKS PASSED");
    process.exit(0);
  })
  .catch((err) => {
    console.error("SMOKE CHECK FAILED:", err);
    process.exit(1);
  });
