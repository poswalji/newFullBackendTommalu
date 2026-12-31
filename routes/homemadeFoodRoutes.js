const express = require('express');
const router = express.Router();
const dailyMenuController = require('../controllers/dailyMenuController');
const subscriptionPlanController = require('../controllers/subscriptionPlanController');
const { protect, restrictTo } = require('../middleware/authMiddleware'); // Assuming auth logic exists

// Public menu and plans
router.get('/today', dailyMenuController.getTodayMenu);
router.get('/plans', subscriptionPlanController.getPlans);
router.post('/plans/purchase', protect, subscriptionPlanController.purchaseSubscription);
router.post('/prepare', protect, (req, res, next) => {
    req.prepareMeal = true;
    next();
}, dailyMenuController.placeOrder);
router.post('/order', protect, dailyMenuController.placeOrder);

// Admin Routes (Protected)
// Assuming 'storeOwner' or 'admin' role is required
router.use(protect); // Ensure user is logged in
router.use(restrictTo('admin')); // Restrict to admin only

router.patch('/update', dailyMenuController.updateMenu);
router.patch('/order/:id/confirm', dailyMenuController.confirmOrder);
router.get('/dashboard', dailyMenuController.getDashboardStats);

// Subscription Plan Mgmt
router.get('/plans/all', subscriptionPlanController.getAllPlansAdmin);
router.post('/plans', subscriptionPlanController.createPlan);
router.patch('/plans/:id', subscriptionPlanController.updatePlan);
router.delete('/plans/:id', subscriptionPlanController.deletePlan);

// Generic CRUD Routes (Merged)
// Food Items
router.get('/', dailyMenuController.getAllHomemadeFoods);
router.post('/', dailyMenuController.createHomemadeFood);
router.patch('/:id', dailyMenuController.updateHomemadeFood);
router.delete('/:id', dailyMenuController.deleteHomemadeFood);

// Analytics
router.get('/sales-report', dailyMenuController.salesReport);
router.post('/orders/:id/cash-handover', dailyMenuController.recordCashHandover);
router.get('/analytics', dailyMenuController.getAnalytics);

// Orders
router.get('/orders', dailyMenuController.getAllOrders);
router.get('/orders/manual/options', dailyMenuController.manualOptions);
router.post('/orders/manual/customer', dailyMenuController.manualCustomer);
router.post('/orders/manual', dailyMenuController.createManualOrder); // Manual WhatsApp/Offline Single Order
router.get('/orders/:id', dailyMenuController.getOrderById);
router.patch('/orders/:id/status', dailyMenuController.updateOrderStatus);

module.exports = router;
