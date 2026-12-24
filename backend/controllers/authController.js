const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const emailValidator = require('email-validator');
const User = require('../models/User');
const Otp = require('../models/Otp');
const PendingRegistration = require('../models/PendingRegistration');
const { sendEmailOtp } = require('../middleware/sendEmailOtp');
const { saveOtpToDB } = require('../middleware/otpHelper');

const ACCESS_COOKIE = 'access_token';
const REFRESH_COOKIE = 'refresh_token';
const CSRF_COOKIE = 'csrf_token';

const ACCESS_TTL = 15 * 60 * 1000;
const REFRESH_TTL_NORMAL = 24 * 60 * 60 * 1000;
const REFRESH_TTL_REMEMBER = 7 * 24 * 60 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;

const IS_SECURE = process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production';

const generateOTP = () => Math.floor(100000 + Math.random() * 900000).toString();

const getBaseCookieOptions = () => ({
    secure: IS_SECURE,
    sameSite: 'lax',
    path: '/',
});

exports.login = async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const remember = Boolean(req.body?.remember);

    try {
        const user = await User.findOne({ email });
        if (!user) return res.status(400).json({ message: 'Invalid credentials' });

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) return res.status(400).json({ message: 'Invalid credentials' });

        const accessToken = jwt.sign(
            { userId: user._id, role: user.role },
            process.env.JWT_SECRET,
            { expiresIn: '15m' }
        );

        const refreshToken = jwt.sign(
            { userId: user._id, role: user.role },
            process.env.REFRESH_TOKEN_SECRET,
            { expiresIn: remember ? '7d' : '1d' }
        );

        const csrfToken = crypto.randomBytes(32).toString('hex');
        const baseCookieOptions = getBaseCookieOptions();

        if (remember) {
            res.cookie(ACCESS_COOKIE, accessToken, { ...baseCookieOptions, httpOnly: true, maxAge: ACCESS_TTL });
            res.cookie(REFRESH_COOKIE, refreshToken, { ...baseCookieOptions, httpOnly: true, maxAge: REFRESH_TTL_REMEMBER });
            res.cookie(CSRF_COOKIE, csrfToken, { ...baseCookieOptions, httpOnly: false, maxAge: REFRESH_TTL_REMEMBER });
        } else {
            res.cookie(ACCESS_COOKIE, accessToken, { ...baseCookieOptions, httpOnly: true });
            res.cookie(REFRESH_COOKIE, refreshToken, { ...baseCookieOptions, httpOnly: true });
            res.cookie(CSRF_COOKIE, csrfToken, { ...baseCookieOptions, httpOnly: false });
        }

        return res.status(200).json({
            message: 'Login successful',
            csrfToken,
        });
    } catch (err) {
        console.error('Login Error:', err);
        return res.status(500).json({ message: 'Server error' });
    }
};

exports.register = async (req, res) => {
    const fullname = String(req.body?.fullname || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!fullname) {
        return res.status(400).json({ message: 'Full name is required.' });
    }
    if (!emailValidator.validate(email)) {
        return res.status(400).json({ message: 'Invalid email address or domain does not exist.' });
    }
    if (password.length < 6) {
        return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }

    try {
        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({ message: 'Email is already registered. Please login.' });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const otp = generateOTP();

        try {
            await sendEmailOtp(email, otp, 'register');
        } catch (mailError) {
            console.error('[AuthController] Mail Delivery Failed:', mailError);
            return res.status(400).json({
                message: 'Could not deliver OTP. Please ensure this email exists and can receive messages.',
            });
        }

        // Persist pending registration in MongoDB so OTP survives server restarts
        await PendingRegistration.findOneAndUpdate(
            { email },
            {
                fullname,
                email,
                password: hashedPassword,
                otp,
                expiresAt: new Date(Date.now() + OTP_TTL_MS),
            },
            { upsert: true, new: true }
        );

        return res.status(200).json({
            message: 'OTP has been sent. Please verify to complete registration.',
        });
    } catch (error) {
        console.error('Register error:', error);
        return res.status(500).json({ message: 'Server error' });
    }
};

exports.verify = async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const otp = String(req.body?.otp || '').trim();

    try {
        const pending = await PendingRegistration.findOne({ email });
        if (!pending || pending.expiresAt.getTime() < Date.now()) {
            if (pending) await PendingRegistration.deleteOne({ _id: pending._id });
            return res.status(400).json({
                message: 'No valid pending registration found for this email. It may have expired.',
            });
        }

        if (pending.otp !== otp) {
            return res.status(400).json({ message: 'Invalid OTP code.' });
        }

        const existing = await User.findOne({ email });
        if (existing) {
            await PendingRegistration.deleteOne({ _id: pending._id });
            return res.status(400).json({ message: 'Email is already registered. Please login.' });
        }

        await User.create({
            fullname: pending.fullname,
            email: pending.email,
            password: pending.password,
        });

        await PendingRegistration.deleteOne({ _id: pending._id });
        return res.status(200).json({ message: 'User registered successfully' });
    } catch (error) {
        console.error('Verify error:', error);
        return res.status(500).json({ message: 'Server error during verification' });
    }
};

exports.refreshToken = async (req, res) => {
    const incomingRefreshToken = req.cookies[REFRESH_COOKIE];
    const baseOptions = getBaseCookieOptions();

    if (!incomingRefreshToken) {
        res.clearCookie(ACCESS_COOKIE, { ...baseOptions, httpOnly: true });
        res.clearCookie(REFRESH_COOKIE, { ...baseOptions, httpOnly: true });
        res.clearCookie(CSRF_COOKIE, baseOptions);
        return res.status(401).json({ message: 'Refresh token missing' });
    }

    try {
        const payload = jwt.verify(incomingRefreshToken, process.env.REFRESH_TOKEN_SECRET);

        // Reload user to pick up role changes and reject deleted accounts immediately
        const user = await User.findById(payload.userId).select('_id role').lean();
        if (!user) {
            res.clearCookie(ACCESS_COOKIE, { ...baseOptions, httpOnly: true });
            res.clearCookie(REFRESH_COOKIE, { ...baseOptions, httpOnly: true });
            res.clearCookie(CSRF_COOKIE, baseOptions);
            return res.status(401).json({ message: 'Account no longer exists' });
        }

        const newAccessToken = jwt.sign(
            { userId: user._id, role: user.role },
            process.env.JWT_SECRET,
            { expiresIn: '15m' }
        );

        res.cookie(ACCESS_COOKIE, newAccessToken, {
            ...baseOptions,
            httpOnly: true,
            maxAge: ACCESS_TTL,
        });

        return res.status(200).json({ message: 'Token refreshed successfully' });
    } catch {
        res.clearCookie(ACCESS_COOKIE, { ...baseOptions, httpOnly: true });
        res.clearCookie(REFRESH_COOKIE, { ...baseOptions, httpOnly: true });
        res.clearCookie(CSRF_COOKIE, baseOptions);
        return res.status(403).json({ message: 'Refresh token invalid or expired. Please login again.' });
    }
};

exports.logout = (req, res) => {
    const baseOptions = getBaseCookieOptions();
    res.clearCookie(ACCESS_COOKIE, { ...baseOptions, httpOnly: true });
    res.clearCookie(REFRESH_COOKIE, { ...baseOptions, httpOnly: true });
    res.clearCookie(CSRF_COOKIE, baseOptions);
    return res.status(200).json({ message: 'Logged out successfully' });
};

exports.sendForgotPasswordOtp = async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ message: 'Email is required.' });

    try {
        const user = await User.findOne({ email }).select('_id').lean();
        // Return generic message to prevent email enumeration
        if (!user) {
            return res.status(200).json({ message: 'If this email is registered, an OTP has been sent.' });
        }

        const otp = generateOTP();
        try {
            await saveOtpToDB(email, otp);
            await sendEmailOtp(email, otp, 'forgot');
        } catch (mailError) {
            console.error('[AuthController] Forgot OTP Mail Error:', mailError);
            return res.status(500).json({ message: 'Could not deliver OTP. Please try again later.' });
        }

        return res.status(200).json({ message: 'If this email is registered, an OTP has been sent.' });
    } catch (error) {
        console.error('Error sending OTP:', error);
        return res.status(500).json({ message: 'Failed to send OTP' });
    }
};

exports.resetPassword = async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const otp = String(req.body?.otp || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (newPassword.length < 6) {
        return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }

    try {
        const record = await Otp.findOne({ email });
        if (!record || record.expiresAt.getTime() < Date.now() || record.otp !== otp) {
            if (record && record.expiresAt.getTime() < Date.now()) {
                await Otp.deleteOne({ _id: record._id });
            }
            return res.status(400).json({ message: 'Invalid or expired OTP' });
        }

        const hashed = await bcrypt.hash(newPassword, 10);
        await User.findOneAndUpdate({ email }, { password: hashed });
        await Otp.deleteOne({ _id: record._id });

        return res.status(200).json({ message: 'Password reset successfully' });
    } catch (err) {
        console.error('Reset password error:', err);
        return res.status(500).json({ message: 'Server error during reset' });
    }
};
