const EventEmitter = require('events');
class BadgeEmitter extends EventEmitter {}
const badgeEvents = new BadgeEmitter();
const Badge = require('../models/Badge');
const User = require('../models/User');
const socketService = require('./socketService');

/**
 * Core function to award a badge to a user.
 * Checks if the user already owns the badge; if not, adds it and emits a real-time notification.
 * @param {String} userId - The ID of the user receiving the badge.
 * @param {String} badgeName - The name of the badge to award.
 * @param {String} description - The description of the achievement.
 */
async function awardBadge(userId, badgeName, description) {
    try {
        const user = await User.findById(userId);
        if (!user) return;

        // 1. Tìm huy chương thật trong Collection Badge của Database
        const badgeDoc = await Badge.findOne({ name: badgeName });
        
        if (!badgeDoc) {
            console.log(`[CẢNH BÁO] Huy chương "${badgeName}" chưa được tạo trong Database. Hãy Insert nó vào Collection badges trước!`);
            return;
        }

        // 2. Kiểm tra xem User đã có huy chương này trong mảng earnedBadges chưa
        const alreadyOwned = user.earnedBadges.some(
            (eb) => eb.badgeId.toString() === badgeDoc._id.toString()
        );

        // 3. Nếu chưa có thì cấp phát chuẩn theo Schema
        if (!alreadyOwned) {
            user.earnedBadges.push({ 
                badgeId: badgeDoc._id, 
                earnedAt: new Date() 
            });
            await user.save();

            // 4. Bắn thông báo Socket
            await socketService.sendNotification({
                userId: user._id,
                title: `New Badge: ${badgeName}`,
                message: description,
                type: 'badge', 
                link: `/badges`
            });
        }
    } catch (error) {
        console.error("[BadgeService] Error awarding badge:", error);
    }
}

// ==== Test Controller Event Listener ====

/**
 * Event: Fired when a user successfully completes a test.
 * Payload: { userId, subject, percent }
 */
badgeEvents.on('test_completed', async ({ userId, subject, percent }) => {
    // The Perfect Mind (Achieved 100%)
    if (percent === 100) {
        await awardBadge(
            userId, 
            "The Perfect Mind", 
            "Excellent! You achieved a perfect 100% score on a test."
        );
    } 
    // High Achiever (Achieved >= 85%)
    else if (percent >= 85) {
        await awardBadge(
            userId, 
            "High Achiever", 
            "Great performance! You surpassed the 85% score mark."
        );
    }
});

/**
 * Event: Fired to evaluate answer streaks (Accuracy Streak).
 * Payload: { userId, subject, answers }
 */
// TẠO BỘ TỪ ĐIỂN ĐỂ DỊCH MÃ CODE THÀNH TÊN HUY CHƯƠNG ĐẸP
const SUBJECT_MAP = {
    math: "Mathematics",
    physics: "Physics",
    chemistry: "Chemistry",
    english: "English"
};

const TYPE_MAP = {
    mcq: "MCQ",
    tf: "TF",             // Hoặc "True/False" tùy theo cách bạn đặt tên trong DB
    boolean: "TF",        // Đề phòng trường hợp Frontend gửi lên là 'boolean'
    short_answer: "Short Answer",
    essay: "Essay"
};

// CÁC MỐC HUY CHƯƠNG THEO THIẾT KẾ CỦA BẠN
const MILESTONES = [
    { count: 10, level: "Explorer" },
    { count: 20, level: "Foundational" },
    { count: 50, level: "Insightful" },
    { count: 100, level: "Master" },
    { count: 200, level: "Scholarly" },
    { count: 500, level: "Enlightened" }
];

badgeEvents.on('answers_batch_submitted', async ({ userId, subject, answers }) => {
    if (!answers || answers.length === 0) return;

    const user = await User.findById(userId);
    if (!user) return;

    const earnedNewBadges = [];

    answers.forEach(ans => {
        // Essays are graded asynchronously by AI — never reset essay streak on submission
        if (ans.type === 'essay') return;

        const schemaType = ans.type === 'boolean' ? 'tf' : ans.type;
        const isCorrect = ans.isCorrect === true;

        if (subject && schemaType && user.streaks[subject] && user.streaks[subject][schemaType]) {
            if (isCorrect) {
                user.streaks[subject][schemaType].current += 1;
                const currentStreak = user.streaks[subject][schemaType].current;

                if (currentStreak > user.streaks[subject][schemaType].highest) {
                    user.streaks[subject][schemaType].highest = currentStreak;
                }

                const hitMilestone = MILESTONES.find(m => m.count === currentStreak);
                if (hitMilestone) {
                    const subjName = SUBJECT_MAP[subject] || subject;
                    const typeName = TYPE_MAP[schemaType] || schemaType;
                    earnedNewBadges.push({
                        name: `${subjName} ${typeName} ${hitMilestone.level}`,
                        desc: `Outstanding! You've reached a streak of ${currentStreak} correct answers in ${subjName} ${typeName}.`
                    });
                }
            } else {
                user.streaks[subject][schemaType].current = 0;
            }
        }
    });

    user.markModified('streaks');
    await user.save();

    for (const badge of earnedNewBadges) {
        await awardBadge(userId, badge.name, badge.desc);
    }
});

/**
 * Event: Fired after an essay answer is graded by AI.
 * Payload: { userId, subject, score }
 */
badgeEvents.on('essay_graded', async ({ userId, subject, score }) => {
    if (!subject || !userId) return;
    const user = await User.findById(userId);
    if (!user || !user.streaks?.[subject]?.essay) return;

    const passed = Number(score) >= 5;
    let earnedBadge = null;

    if (passed) {
        user.streaks[subject].essay.current += 1;
        const currentStreak = user.streaks[subject].essay.current;
        if (currentStreak > user.streaks[subject].essay.highest) {
            user.streaks[subject].essay.highest = currentStreak;
        }
        const hitMilestone = MILESTONES.find(m => m.count === currentStreak);
        if (hitMilestone) {
            const subjName = SUBJECT_MAP[subject] || subject;
            earnedBadge = {
                name: `${subjName} Essay ${hitMilestone.level}`,
                desc: `Outstanding! You've reached a streak of ${currentStreak} passing answers in ${subjName} Essay.`
            };
        }
    } else {
        user.streaks[subject].essay.current = 0;
    }

    user.markModified('streaks');
    await user.save();

    if (earnedBadge) {
        await awardBadge(userId, earnedBadge.name, earnedBadge.desc);
    }
});

module.exports = { badgeEvents };