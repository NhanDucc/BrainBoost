const User = require('../models/User');
const ContactMessage = require('../models/ContactMessage');
const socketService = require('../services/socketService');
const { transporter } = require('../middleware/mailer');

exports.send = async (req, res) => {
    try {
        const { subject, category, orderId, message } = req.body;

        if (!subject?.trim() || !message?.trim()) {
            return res.status(400).json({ message: 'Subject and Message are required.' });
        }

        const user = await User.findById(req.userId).select('fullname email');
        if (!user) return res.status(404).json({ message: 'User does not exist.' });

        await ContactMessage.create({
            user: req.userId,
            subject: subject.trim(),
            category: category || 'General',
            orderId: orderId || '',
            message: message.trim(),
            isRead: false,
        });

        const html = `
        <div style="font-family:Arial,sans-serif;font-size:14px;color:#333">
            <h2>New Contact Message</h2>
            <table cellpadding="6" cellspacing="0" style="border-collapse:collapse">
            <tr><td><b>From</b></td><td>${user.fullname} &lt;${user.email}&gt;</td></tr>
            <tr><td><b>Category</b></td><td>${category || 'General'}</td></tr>
            ${orderId ? `<tr><td><b>Order/Course</b></td><td>${orderId}</td></tr>` : ''}
            <tr><td><b>Submitted at</b></td><td>${new Date().toLocaleString()}</td></tr>
            </table>
            <hr/>
            <div style="white-space:pre-wrap">${message}</div>
        </div>
        `;

        // Deliver email notification to admin inbox (non-fatal if SMTP is unconfigured in dev)
        try {
            if (process.env.EMAIL_USER) {
                await transporter.sendMail({
                    from: `"BrainBoost Support" <${process.env.EMAIL_USER}>`,
                    to: process.env.EMAIL_USER,
                    replyTo: user.email,
                    subject: `[Support] ${subject.trim()}`,
                    html,
                });
            }
        } catch (mailErr) {
            console.warn('[ContactController] Admin email notification skipped:', mailErr.message);
        }

        return res.json({ message: 'Your contact request has been submitted.' });
    } catch (err) {
        console.error('contact send error:', err);
        return res.status(500).json({ message: 'Failed to submit your contact request' });
    }
};

exports.getUnreadMessages = async (req, res) => {
    try {
        const messages = await ContactMessage.find({ isRead: false })
            .populate('user', 'fullname email avatarUrl')
            .sort({ createdAt: -1 });
        res.json(messages);
    } catch {
        res.status(500).json({ message: 'Failed to fetch messages' });
    }
};

exports.markAsRead = async (req, res) => {
    try {
        await ContactMessage.findByIdAndUpdate(req.params.id, { isRead: true });
        res.json({ message: 'Marked as read' });
    } catch {
        res.status(500).json({ message: 'Failed to mark as read' });
    }
};

exports.replyTicket = async (req, res) => {
    try {
        const replyMessage = String(req.body?.replyMessage || '').trim();
        if (!replyMessage) {
            return res.status(400).json({ message: 'Reply message is required.' });
        }

        const ticket = await ContactMessage.findById(req.params.id).populate('user');
        if (!ticket) return res.status(404).json({ message: 'Ticket not found' });

        ticket.isRead = true;
        ticket.adminReply = replyMessage;
        ticket.repliedAt = new Date();
        ticket.repliedBy = req.userId;
        await ticket.save();

        await socketService.sendNotification({
            userId: ticket.user._id,
            title: 'Support Reply',
            message: `Admin replied to "${ticket.subject}": "${replyMessage}"`,
            type: 'system',
            link: '/contact',
        });

        try {
            if (process.env.EMAIL_USER && ticket.user?.email) {
                await transporter.sendMail({
                    from: `"BrainBoost Support" <${process.env.EMAIL_USER}>`,
                    to: ticket.user.email,
                    subject: `Re: ${ticket.subject}`,
                    html: `<p>Hi ${ticket.user.fullname || 'there'},</p><p>Our team replied to your ticket:</p><blockquote>${replyMessage}</blockquote>`,
                });
            }
        } catch (mailErr) {
            console.warn('[ContactController] Reply email skipped:', mailErr.message);
        }

        return res.json({ message: 'Reply sent and ticket closed successfully!' });
    } catch (err) {
        console.error('replyTicket error:', err);
        return res.status(500).json({ message: 'Failed to reply to ticket' });
    }
};
