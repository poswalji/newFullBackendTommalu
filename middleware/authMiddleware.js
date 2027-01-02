const { accountFilter } = require('../utils/sessions');
const jwt = require('jsonwebtoken');
const User = require('../models/user');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');

// ✅ Protect routes - verify JWT token
exports.protect = asyncHandler(async (req, res, next) => {
    let token;

    // 1) Check if token exists in headers
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
        token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
        return next(new AppError('You are not logged in. Please log in to get access.', 401));
    }

    try {
        // 2) Verify token
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded.type) return next(new AppError("Please sign in again.",401));

        // 3) Check if user still exists
        const currentUser = await User.findOne(accountFilter(decoded));
        if (!currentUser || currentUser.role==='storeOwner' || currentUser.status==='suspended') {
            return next(new AppError('The user belonging to this token no longer exists.', 401));
        }

        // 4) Grant access to protected route
        req.user = currentUser;
        next();
    } catch (error) {
        return next(new AppError('Invalid token. Please log in again.', 401));
    }
});

// ✅ Optional Auth - Verify token if present, continue as guest if not
exports.isLoggedIn = asyncHandler(async (req, res, next) => {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
        token = req.headers.authorization.split(' ')[1];
    }

    if (token) {
        try {
            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            if (decoded.type) return next(new AppError("Please sign in again.",401));
            const currentUser = await User.findOne(accountFilter(decoded));
            if (currentUser && currentUser.role!=='storeOwner' && currentUser.status!=='suspended') {
                req.user = currentUser;
            }
        } catch (err) {
            // Token invalid or expired, proceed as guest
        }
    }
    next();
});

// ✅ Authorization - check user role
exports.restrictTo = (...roles) => {
    return (req, res, next) => {
        if (!roles.includes(req.user.role)) {
            return next(
                new AppError('You do not have permission to perform this action', 403)
            );
        }
        next();
    };
};

// ✅ Require admin (any admin sub-role)
exports.requireAdmin = (req, res, next) => {
    if (req.user.role !== 'admin') {
        return next(new AppError('Admin access required', 403));
    }
    next();
};

// ✅ Restrict admin to specific sub-roles
exports.restrictAdminTo = (...adminRoles) => {
    return (req, res, next) => {
        if (req.user.role !== 'admin') {
            return next(new AppError('Admin access required', 403));
        }
        // if (adminRoles.length && !adminRoles.includes(req.user.adminRole)) {
        //     return next(new AppError('Insufficient admin privileges', 403));
        // }
        next();
    };
};

// ✅ Optional: Check if user owns the resource
exports.checkOwnership = (model) => {
    return asyncHandler(async (req, res, next) => {
        const doc = await model.findById(req.params.id);

        if (!doc) {
            return next(new AppError('Document not found', 404));
        }

        // Check if user owns the document or is admin
        if (doc.ownerId && doc.ownerId.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
            return next(new AppError('You are not authorized to access this resource', 403));
        }

        // For user-specific documents
        if (doc.userId && doc.userId.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
            return next(new AppError('You are not authorized to access this resource', 403));
        }

        next();
    });
};

// ✅ Delivery Auth Middleware
exports.protectDelivery = asyncHandler(async (req, res, next) => {
    let token;

    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
        token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
        return next(new AppError('Delivery token is missing. Please log in.', 401));
    }

    try {
        // Verify token
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // Verify role
        if (decoded.role !== 'delivery') {
            return next(new AppError('Invalid token role. Access denied.', 403));
        }

        // Fetch delivery boy
        const DeliveryBoy = require('../models/deliveryBoy');
        const deliveryBoy = await DeliveryBoy.findById(decoded.id);

        if (!deliveryBoy) {
            return next(new AppError('Delivery account no longer exists.', 401));
        }

        if (!deliveryBoy.isActive) {
            return next(new AppError('Delivery account is deactivated.', 401));
        }

        // Attach delivery boy to request
        req.deliveryBoy = deliveryBoy;
        next();
    } catch (error) {
        return next(new AppError('Invalid or expired delivery token. Please log in again.', 401));
    }
});
