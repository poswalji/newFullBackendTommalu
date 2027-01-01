const express = require('express');
const router = express.Router();
const deliveryBoyController = require('../controllers/deliveryBoyController');
const dispatchController = require('../controllers/dispatchController');
const { protect, restrictTo } = require('../middleware/authMiddleware');

// Public route for delivery boy login
router.post('/login', deliveryBoyController.loginDeliveryBoy);
router.get('/me', require('../middleware/authMiddleware').protectDelivery, deliveryBoyController.myProfile);
const payroll = require('../controllers/riderPayroll');
router.get('/me/payroll/:month', require('../middleware/authMiddleware').protectDelivery, payroll.self);

// All routes below are protected and restricted to admin
router.use(protect);
router.use(restrictTo('admin'));
router.get('/:id/payroll/:month', payroll.admin);
router.post('/:id/payroll/:month', payroll.admin);

// 1. Unified Dispatch Operations
router.get('/dispatch/unified', dispatchController.getUnifiedDispatch);
router.post('/dispatch/assign', dispatchController.bulkAssignDeliveries);
router.post('/dispatch/unassign', dispatchController.bulkUnassignDeliveries);
router.post('/dispatch/assign-area', dispatchController.assignDeliveryArea);
router.patch('/dispatch/update-sequence', dispatchController.updateDeliverySequence);
router.post('/dispatch/generate-tiffin-deliveries', dispatchController.triggerTiffinGeneration);

// 2. Area Cluster Management
router.get('/areas', dispatchController.getAllAreas);
router.post('/areas', dispatchController.createArea);
router.put('/areas/:id', dispatchController.updateArea);
router.delete('/areas/:id', dispatchController.deleteArea);

// 3. Delivery Rider Performance
router.get('/performance', dispatchController.getRiderPerformance);

// 4. Delivery Boys Fleet Management
router.get('/', deliveryBoyController.getAllDeliveryBoys);
router.post('/', deliveryBoyController.createDeliveryBoy);
router.put('/:id', deliveryBoyController.updateDeliveryBoy);
router.delete('/:id', deliveryBoyController.deactivateDeliveryBoy);

module.exports = router;
