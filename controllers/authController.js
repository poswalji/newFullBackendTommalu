const User = require("../models/user");
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const googleIdentity = require('../utils/googleIdentity');
const jwt = require('jsonwebtoken');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../utils/emailService');
const crypto = require('crypto');

const sessions = require('../utils/sessions');

exports.registerUser = asyncHandler(async (req, res, next) => {
    const { name, email, password, role, phone, addresses } = req.body;

    // ✅ Add basic validation
    if (!name || typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
        return next(new AppError('Please provide name, email, and password', 400));
    }

    // ✅ Check if user already exists
    const existingUser = await User.findOne({ email });
    if (existingUser) {
        return next(new AppError('User already exists with this email', 400));
    }

    // ✅ Generate 6-digit verification code
    const verificationCode = crypto.randomInt(100000, 1000000).toString();
    const verificationCodeExpires = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

    // ✅ Create user with additional fields (support addresses array)
    const userData = {
        name,
        email,
        password,
        role: 'customer',
        emailVerified: false,
        verificationCode,
        verificationCodeExpires
    };
    if (phone) userData.phone = phone;
    if (addresses && Array.isArray(addresses)) {
        userData.addresses = addresses;
    }

    const user = await User.create(userData);

    // ✅ Send verification email
    try {
        await sendVerificationEmail(user.email, verificationCode);
    } catch (emailError) {
        // If email fails, delete the user and return error
        await User.findByIdAndDelete(user._id);
        return next(new AppError('Failed to send verification email. Please try again.', 500));
    }

    // ✅ Generate verification token (30 minutes expiry)
    const verificationToken = jwt.sign(
        { id: user._id, email: user.email, type: 'email_verification' },
        process.env.JWT_SECRET,
        { expiresIn: '30m' }
    );

    res.status(201).json({
        success: true,
        message: 'Registration successful. Please check your email for verification code.',
        verificationToken,
        user: {
            id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            emailVerified: user.emailVerified,
            tokens: user.tokens,
            unseenTokenRewards: user.unseenTokenRewards
        }
    });
});

exports.loginUser = asyncHandler(async (req, res, next) => {
    const { email, password } = req.body;

    // ✅ Check if email and password are provided
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
        return next(new AppError('Please provide email and password', 400));
    }

    // Check if user exists && password is correct
    const user = await User.findOne({ email }).select('+password');

    if (!user || !user.password || !(await user.correctPassword(password))) {
        return next(new AppError('Incorrect email or password', 401));
    }

    if (user.role==='storeOwner' || user.status==='suspended') return next(new AppError('Account unavailable',403));
    // ✅ Check if email is verified
    if (!user.emailVerified) {
        // Generate new verification code if expired
        const verificationCode = crypto.randomInt(100000, 1000000).toString();
        const verificationCodeExpires = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

        user.verificationFailures = 0; user.verificationCode = verificationCode;
        user.verificationCodeExpires = verificationCodeExpires;
        await user.save({ validateBeforeSave: false });

        // Send verification email
        try {
            await sendVerificationEmail(user.email, verificationCode);
        } catch (emailError) {
            console.error('Error sending verification email:', emailError);
        }

        // Generate verification token
        const verificationToken = jwt.sign(
            { id: user._id, email: user.email, type: 'email_verification' },
            process.env.JWT_SECRET,
            { expiresIn: '30m' }
        );

        // Return error with verification token
        const error = new AppError('Please verify your email first. Verification code has been sent to your email.', 403);
        error.verificationToken = verificationToken;
        return next(error);
    }

    const token = await sessions.issue(user, res, req.body.rememberMe === true);

    res.status(200).json({
        success: true,
        token,
        user: {
            id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            phone: user.phone,
            addresses: user.addresses || [],
            tokens: user.tokens,
            unseenTokenRewards: user.unseenTokenRewards
        }
    });
});

// ✅ NEW: Logout User
exports.logoutUser = asyncHandler(async (req, res, next) => {
    await sessions.revoke(req, res);

    res.status(200).json({
        success: true,
        message: 'Logged out successfully'
    });
});

// ✅ NEW: Google Authentication
//// ✅ IMPROVED: Google Authentication with Real User Data
// ✅ UPDATED: Google Authentication with Unique Data
exports.googleAuth = asyncHandler(async (req, res, next) => {
    const { token: googleToken } = req.body;

    if (typeof googleToken !== 'string' || !googleToken || googleToken.length > 8192)
        return next(new AppError('Google token is required', 400));

    const { email, name, googleId, authoritative } = await googleIdentity(googleToken);
    let user = await User.findOne({ googleId }) || await User.findOne({ email });
    if (user) {
        if (user.status === 'suspended' || user.role === 'storeOwner')
            return next(new AppError('Account unavailable', 403));
        if (user.email !== email || (user.googleId && user.googleId !== googleId) ||
            (!user.googleId && (!authoritative || !user.emailVerified)))
            return next(new AppError('Please sign in with your existing method and verify your email.', 403));
        if (!user.googleId || !user.emailVerified) {
            user = await User.findOneAndUpdate({ _id: user._id, email,
                $or: [{ googleId }, { googleId: null }, { googleId: '' }] },
                { $set: { googleId, emailVerified: true }, $unset: { verificationCode: 1, verificationCodeExpires: 1 } },
                { new: true });
            if (!user) return next(new AppError('Account link failed', 409));
        }
    } else {
        user = await User.create({ name: name || 'Google User', email, googleId,
            emailVerified: true, role: 'customer', phone: '' });
    }
    const token = await sessions.issue(user, res);

        res.status(200).json({
            success: true,
            message: 'Google authentication successful',
            token: token,
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
                phone: user.phone || '',
                addresses: user.addresses || [],
                avatar: user.avatar,
                tokens: user.tokens,
                unseenTokenRewards: user.unseenTokenRewards
            }
        });

});

// ✅ Get current user profile
exports.getMe = asyncHandler(async (req, res, next) => {
    const user = req.user;
    if (!user) return next(new AppError('User not found', 404));
    res.status(200).json({
        success: true,
        user: {
            id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            phone: user.phone,
            addresses: user.addresses || [],
            status: user.status,
            adminRole: user.adminRole,
            tokens: user.tokens,
            unseenTokenRewards: user.unseenTokenRewards
        }
    });
});

// ✅ Update current user profile
exports.updateProfile = asyncHandler(async (req, res, next) => {
    const allowed = ['name', 'phone', 'addresses'];
    const updates = {};
    allowed.forEach((k) => {
        if (req.body[k] !== undefined) updates[k] = req.body[k];
    });

    const user = await User.findByIdAndUpdate(req.user._id, updates, { new: true, runValidators: true });
    if (!user) return next(new AppError('User not found', 404));
    res.status(200).json({
        success: true,
        data: {
            id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            phone: user.phone,
            addresses: user.addresses || [],
            tokens: user.tokens,
            unseenTokenRewards: user.unseenTokenRewards
        }
    });
});

// ✅ Change password
exports.changePassword = asyncHandler(async (req, res, next) => {
    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
        return next(new AppError('currentPassword and newPassword are required', 400));
    }

    const user = await User.findById(req.user._id).select('+password');
    if (!user) return next(new AppError('User not found', 404));

    const ok = user.password && await user.correctPassword(currentPassword);
    if (!ok) return next(new AppError('Current password is incorrect', 400));

    user.password = newPassword;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    user.sessions = [];
    user.legacyDisabled = true;
    await user.save();

    res.status(200).json({ success: true, message: 'Password updated successfully' });
});

// ✅ Delete account
exports.deleteAccount = asyncHandler(async (req, res, next) => {
    await User.findByIdAndDelete(req.user._id);
    res.status(204).json({ success: true, data: null });
});

// ✅ Verify Email with Code
exports.verifyEmail = asyncHandler(async (req, res, next) => {
    const { code, verificationToken } = req.body;

    if (typeof code !== 'string' || !code || !verificationToken) {
        return next(new AppError('Verification code and token are required', 400));
    }

    // Verify JWT token
    let decoded;
    try {
        decoded = jwt.verify(verificationToken, process.env.JWT_SECRET);
        if (decoded.type !== 'email_verification') {
            return next(new AppError('Invalid verification token', 400));
        }
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            return next(new AppError('Verification token has expired. Please register again.', 401));
        }
        return next(new AppError('Invalid verification token', 400));
    }

    // Find user and verification code
    const user = await User.findById(decoded.id).select('+verificationCode +verificationCodeExpires');

    if (!user) {
        return next(new AppError('User not found', 404));
    }

    // Check if email is already verified
    if (user.emailVerified) {
        return next(new AppError('Email is already verified', 400));
    }

    // Check if verification code matches
    if (!user.verificationCode) return next(new AppError('Request a new code.', 400));
    if (user.verificationCode !== code) {
        const attempt = await User.findOneAndUpdate(
            { _id: user._id, verificationCode: user.verificationCode },
            { $inc: { verificationFailures: 1 } }, { new: true }
        ).select('+verificationFailures');
        if (attempt?.verificationFailures >= 5) {
            await User.updateOne({ _id: user._id, verificationCode: user.verificationCode },
                { $unset: { verificationCode: 1, verificationCodeExpires: 1 } });
        }
        return next(new AppError('Invalid verification code', 400));
    }

    // Check if verification code has expired
    if (user.verificationCodeExpires < new Date()) {
        // Generate new code
        const newCode = crypto.randomInt(100000, 1000000).toString();
        const newExpires = new Date(Date.now() + 30 * 60 * 1000);

        user.verificationFailures = 0; user.verificationCode = newCode;
        user.verificationCodeExpires = newExpires;
        await user.save({ validateBeforeSave: false });

        // Send new verification email
        try {
            await sendVerificationEmail(user.email, newCode);
        } catch (emailError) {
            console.error('Error sending verification email:', emailError);
        }

        return next(new AppError('Verification code has expired. A new code has been sent to your email.', 400));
    }

    user.$where = { verificationCode: code, verificationCodeExpires: { $gt: new Date() } };
    user.emailVerified = true;
    user.verificationCode = undefined;
    user.verificationCodeExpires = undefined;
    await user.save({ validateBeforeSave: false });

    // Generate auth token for the user and refresh token
    const token = await sessions.issue(user, res);

    res.status(200).json({
        success: true,
        message: 'Email verified successfully',
        token,
        user: {
            id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            phone: user.phone,
            emailVerified: user.emailVerified,
            addresses: user.addresses || [],
            tokens: user.tokens,
            unseenTokenRewards: user.unseenTokenRewards
        }
    });
});

// ✅ Refresh Access Token using httpOnly cookie
exports.refreshToken = asyncHandler(async (req, res, next) => {
    const token = req.cookies && req.cookies.refreshToken;
    if (!token) return next(new AppError('Refresh token missing', 401));

    const decoded = sessions.readRefresh(token);
    const user = await User.findById(decoded.id);
    if (!user) return next(new AppError('Please sign in again.', 401));
    const access = await sessions.issue(user, res, decoded.remember === true, token);
    res.json({ success: true, token: access });

});

// ✅ Resend Verification Code
exports.resendVerificationCode = asyncHandler(async (req, res, next) => {
    const { verificationToken } = req.body;

    if (!verificationToken) {
        return next(new AppError('Verification token is required', 400));
    }

    // Verify JWT token
    let decoded;
    try {
        decoded = jwt.verify(verificationToken, process.env.JWT_SECRET);
        if (decoded.type !== 'email_verification') {
            return next(new AppError('Invalid verification token', 400));
        }
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            return next(new AppError('Verification token has expired. Please register again.', 401));
        }
        return next(new AppError('Invalid verification token', 400));
    }

    // Find user
    const user = await User.findById(decoded.id);

    if (!user) {
        return next(new AppError('User not found', 404));
    }

    // Check if email is already verified
    if (user.emailVerified) {
        return next(new AppError('Email is already verified', 400));
    }

    // Generate new verification code
    const verificationCode = crypto.randomInt(100000, 1000000).toString();
    const verificationCodeExpires = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

    user.verificationFailures = 0; user.verificationCode = verificationCode;
    user.verificationCodeExpires = verificationCodeExpires;
    await user.save({ validateBeforeSave: false });

    // Send verification email
    try {
        await sendVerificationEmail(user.email, verificationCode);
    } catch (emailError) {
        return next(new AppError('Failed to send verification email. Please try again.', 500));
    }

    res.status(200).json({
        success: true,
        message: 'Verification code has been resent to your email'
    });
});

// ✅ Forgot Password
exports.forgotPassword = asyncHandler(async (req, res, next) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email) return next(new AppError('Please provide your email address', 400));

    const acknowledge = () => res.status(200).json({
        success: true,
        message: 'If an account with that email exists, a password reset link has been sent.'
    });

    // Password is excluded by default. Check eligibility in Mongo without reading the hash.
    const user = await User.findOne({ email, password: { $type: 'string', $ne: '' } })
        .select('_id email').lean();
    if (!user) return acknowledge();

    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetPasswordToken = crypto.createHash('sha256').update(resetToken).digest('hex');
    const resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000);
    const saved = await User.updateOne({ _id: user._id }, {
        $set: { resetPasswordToken, resetPasswordExpires }
    });
    if (!saved.matchedCount) return acknowledge();

    try {
        const base = process.env.FRONTEND_URL || 'https://tommalu.com';
        const url = new URL('/reset-password', base);
        url.searchParams.set('token', resetToken);
        await sendPasswordResetEmail(user.email, resetToken, url.toString());
    } catch (err) {
        // A slower failed send must not invalidate a newer reset request.
        await User.updateOne({ _id: user._id, resetPasswordToken }, {
            $unset: { resetPasswordToken: 1, resetPasswordExpires: 1 }
        });
        return next(new AppError('Failed to send password reset email. Please try again later.', 500));
    }
    return acknowledge();
});

// ✅ Reset Password
exports.resetPassword = asyncHandler(async (req, res, next) => {
    const { token, password } = req.body;

    if (typeof token !== 'string' || typeof password !== 'string' || !token || !password) {
        return next(new AppError('Token and password are required', 400));
    }

    // Validate password length
    if (password.length < 6) {
        return next(new AppError('Password must be at least 6 characters long', 400));
    }

    // Hash the token to compare with stored token
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

    // Find user with valid reset token
    const user = await User.findOne({
        resetPasswordToken: hashedToken,
        resetPasswordExpires: { $gt: new Date() }
    }).select('+resetPasswordToken +resetPasswordExpires');

    if (!user) {
        return next(new AppError('Invalid or expired reset token', 400));
    }

    user.$where = { resetPasswordToken: hashedToken, resetPasswordExpires: { $gt: new Date() } };
    user.emailVerified = true;
    user.password = password;
    user.sessions = [];
    user.legacyDisabled = true;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();

    // Generate new auth token
    const authToken = await sessions.issue(user, res);

    res.status(200).json({
        success: true,
        message: 'Password has been reset successfully',
        token: authToken,
        user: {
            id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            phone: user.phone,
            addresses: user.addresses || [],
            tokens: user.tokens,
            unseenTokenRewards: user.unseenTokenRewards
        }
    });
});

// ✅ Save FCM Token
exports.saveFcmToken = asyncHandler(async (req, res, next) => {
    const { token } = req.body;
    
    if (!token) {
        return next(new AppError('FCM token is required', 400));
    }

    const updatedUser = await User.findByIdAndUpdate(
        req.user._id,
        {
            $addToSet: { fcmTokens: token },
            $set: { fcmToken: token }
        },
        { new: true }
    );
    
    if (!updatedUser) {
        return next(new AppError('User not found', 404));
    }

    // Keep only last 5 tokens to avoid unbounded array growth
    if (updatedUser.fcmTokens && updatedUser.fcmTokens.length > 5) {
        await User.findByIdAndUpdate(req.user._id, {
            $set: { fcmTokens: updatedUser.fcmTokens.slice(-5) }
        });
    }

    res.status(200).json({
        success: true,
        message: 'FCM token saved successfully'
    });
});