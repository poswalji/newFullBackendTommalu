const mongoose = require('mongoose');
const {closed} = require('./deliveryRouting');
const Payment = require('../models/payment');
const User = require('../models/user');
const AppError = require('../utils/appError');

// Compare the observed rider and state at write time. Race losers never receive credit.
module.exports = async function transition(Model, original, patch) {
  const delivered = patch.status.toLowerCase()==='delivered';
  const tiffin = Model.modelName==='DailyDelivery';
  if (closed(original.status) || original.cashHandover)
    throw new AppError('This stop is already closed. Refresh deliveries.',409);
  if (delivered) {
    patch[Model.modelName==='Order'?'deliveredTime':'deliveredAt']=new Date();
    if (!tiffin && original.paymentMethod==='cash_on_delivery')
      patch.paymentStatus=Model.modelName==='Order'?'paid':'received';
  }
  const result = await mongoose.connection.transaction(async session=>{
    const updated=await Model.findOneAndUpdate({
      _id:original._id,status:original.status,assignedTo:original.assignedTo || null,
      ...(tiffin ? {deliveryBoyId:original.deliveryBoyId || null} : {cashHandover:null})
    },{$set:patch},{new:true,runValidators:true,session});
    if (!updated) throw new AppError('Assignment or delivery status changed. Refresh the list.',409);
    if (delivered && !tiffin) {
      if (original.paymentMethod==='cash_on_delivery') await Payment.updateOne({
        orderId:updated._id,paymentMethod:'cash_on_delivery',status:'pending'
      },{$set:{status:'completed',payoutStatus:'eligible'}},{session});
      const customer=updated.userId || updated.customerId;
      if (customer && (Model.modelName!=='Order' || updated.metadata?.isHomemade || updated.source==='whatsapp_manual'))
        await User.updateOne({_id:customer},{$inc:{tokens:50,unseenTokenRewards:50}},{session});
    }
    return updated;
  });
  require('./stopTracking').changed(result.assignedTo);
  return result;
};
