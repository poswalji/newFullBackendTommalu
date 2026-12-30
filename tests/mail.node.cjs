const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

test('Gmail uses DNS, verified TLS and finite timeouts. Other services remain selectable', async t => {
  const prev = process.env.EMAIL_SERVICE;
  t.after(()=>{ if(prev===undefined) delete process.env.EMAIL_SERVICE; else process.env.EMAIL_SERVICE=prev; });
  let config;
  const email = proxyquire('../utils/emailService',{nodemailer:{
    createTransport(options) {
      config=options;
      return {sendMail:async()=>({messageId:'mock'})};
    }
  }});
  process.env.EMAIL_SERVICE='gmail';
  await email.sendVerificationEmail('test@example.invalid','123456');
  assert.equal(config.host,'smtp.gmail.com');
  assert.equal(config.port,465);
  assert.equal(config.secure,true);
  assert.equal(config.tls.rejectUnauthorized,true);
  for(const key of ['dnsTimeout','connectionTimeout','socketTimeout','greetingTimeout'])
    assert.ok(config[key]>0 && config[key]<=15000);
  process.env.EMAIL_SERVICE='Outlook365';
  await email.sendVerificationEmail('test@example.invalid','123456');
  assert.equal(config.service,'Outlook365');
  assert.equal(config.host,undefined);
});

test('account, tracking, admin and customer messages render through Nodemailer without a network', async t=>{
  const previous=process.env.EMAIL_USER;
  process.env.EMAIL_USER='from@example.invalid';
  t.after(()=>{if(previous===undefined) delete process.env.EMAIL_USER; else process.env.EMAIL_USER=previous;});
  const transport=require('nodemailer').createTransport({streamTransport:true,buffer:true});
  const rendered=[];
  const email=proxyquire('../utils/emailService',{nodemailer:{
    createTransport:()=>({sendMail:async options=>{
      const info=await transport.sendMail(options);
      rendered.push(info);
      return info;
    }})
  }});
  const to='to@example.invalid';
  const data={orderId:'abc123',orderNumber:'ABC123',status:'Confirmed',customerName:'Guest',
    mobileNumber:'0000000000',quantity:1,foodName:'Thali',finalAmount:99,finalPrice:99,
    deliveryAddress:{street:'Test',city:'Jaipur',pincode:'303002'}};
  await email.sendVerificationEmail(to,'123456');
  await email.sendPasswordResetEmail(to,'fake','https://example.invalid/reset');
  await email.sendOrderTrackingEmail(to,data);
  await email.sendHomemadeFoodOrderNotification(to,data);
  await email.sendHomemadeFoodOrderStatusUpdate(to,{...data,status:'confirmed'});
  assert.equal(rendered.length,5);
  for(const item of rendered){
    assert.deepEqual(item.envelope.to,[to]);
    assert.match(item.message.toString(),/Subject: /);
  }
});
