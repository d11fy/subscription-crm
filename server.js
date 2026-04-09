/**
 * ============================================================
 * server.js — خادم النظام الكامل
 * Express + Socket.io + WhatsApp-web.js
 * ============================================================
 *
 * التشغيل:
 *   1. npm install
 *   2. node server.js
 *   3. افتح http://localhost:3001 في المتصفح
 *   4. اذهب إلى الإعدادات وامسح QR Code بهاتفك
 *
 * الميزات:
 *   - يخدم الواجهة الأمامية من مجلد public/
 *   - QR Code يظهر مباشرة في الإعدادات عبر Socket.io
 *   - تذكيرات تلقائية كل 5 دقائق لكل العملاء المنتهية اشتراكاتهم
 *   - لا حاجة لأي إعداد إضافي
 * ============================================================
 */

const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode   = require('qrcode-terminal');
const QRCode   = require('qrcode');
const express  = require('express');
const cors     = require('cors');
const http     = require('http');
const { Server } = require('socket.io');
const path     = require('path');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, {
  cors: { origin: '*' },
});
const PORT   = 3001;

app.use(cors());
app.use(express.json());
/* خدمة الملفات الثابتة من public/ */
app.use(express.static(path.join(__dirname, 'public')));

/* ══════════════════════════════════════════════════════════
   حالة واتساب
══════════════════════════════════════════════════════════ */
let isReady      = false;
let currentQRImg = null;
let qrAttempts   = 0;

/* ══════════════════════════════════════════════════════════
   بيانات العملاء (تُرسَل من المتصفح عند كل تحديث)
══════════════════════════════════════════════════════════ */
let _customers    = [];                /* مصفوفة العملاء النشطين */
let _storeSettings = {
  storeName       : 'المتجر',
  renewLink       : '',
  reminderTemplate: '',
  expiryTemplate  : '',
};

/* مفاتيح التذكيرات المُرسَلة (customerId_type_YYYY-MM-DD) */
const _sentReminders = new Set();

function _reminderKey(id, type) {
  const today = new Date().toISOString().slice(0, 10);
  return `${id}_${type}_${today}`;
}

/* ══════════════════════════════════════════════════════════
   القوالب الافتراضية (تُستخدم إذا لم يُرسِل المتصفح قالباً)
══════════════════════════════════════════════════════════ */
const DEFAULT_REMINDER_TPL =
`🔔 *تذكير تجديد اشتراك*
━━━━━━━━━━━━━━━━━━━━

مرحباً *{اسم}* 👋

📋 *تفاصيل اشتراكك:*
▪️ الاشتراك: *{اشتراك}*
▪️ تاريخ الانتهاء: *{تاريخ_الانتهاء}*
▪️ الوقت المتبقي: ⏰ *{أيام_متبقية}*

اشتراكك في *{المتجر}* سينتهي قريباً.
جدّده مسبقاً واستمر بلا انقطاع 💪

━━━━━━━━━━━━━━━━━━━━
✅ *جدّد اشتراكك الآن*
📲 {رابط_التجديد}
━━━━━━━━━━━━━━━━━━━━
_{المتجر} — نسعد بخدمتك دائماً_ 🙏`;

const DEFAULT_EXPIRY_TPL =
`🔴 *انتهى اشتراكك!*
━━━━━━━━━━━━━━━━━━━━

مرحباً *{اسم}* 👋

للأسف، اشتراكك قد انتهى الآن:

📋 *تفاصيل الاشتراك المنتهي:*
▪️ الاشتراك: *{اشتراك}*
▪️ انتهى في: *{تاريخ_الانتهاء}*

🔄 جدّد الآن للاستمرار في *{المتجر}*!

━━━━━━━━━━━━━━━━━━━━
✅ *جدّد اشتراكك الآن*
📲 {رابط_التجديد}
━━━━━━━━━━━━━━━━━━━━
_{المتجر} — نسعد بخدمتك دائماً_ 🙏`;

/* ── تطبيق القالب على بيانات عميل ─────────────────────── */
function applyTemplate(template, customer, daysLeft) {
  const storeName = _storeSettings.storeName || 'المتجر';
  const renewLink = _storeSettings.renewLink || 'تواصل معنا لإتمام التجديد';

  let timeLeft;
  if (daysLeft === 0)      timeLeft = 'ينتهي اليوم!';
  else if (daysLeft === 1) timeLeft = 'يوم واحد متبقي فقط!';
  else                     timeLeft = `${daysLeft} أيام متبقية`;

  return template
    .replace(/{اسم}/g,             customer.name                 || '')
    .replace(/{اشتراك}/g,          customer.subscriptionTypeName  || '')
    .replace(/{تاريخ_الانتهاء}/g,  customer.endDate              || '')
    .replace(/{أيام_متبقية}/g,     timeLeft)
    .replace(/{المتجر}/g,          storeName)
    .replace(/{رابط_التجديد}/g,    renewLink);
}

function buildMessage(customer, daysLeft) {
  const tpl = _storeSettings.reminderTemplate || DEFAULT_REMINDER_TPL;
  return applyTemplate(tpl, customer, daysLeft);
}

/* ══════════════════════════════════════════════════════════
   جدولة التذكيرات التلقائية
══════════════════════════════════════════════════════════ */
const REMINDER_INTERVAL_MS = 5 * 60 * 1000; /* كل 5 دقائق */

async function runReminderScheduler() {
  if (!isReady) return;
  if (_customers.length === 0) return;

  const now  = new Date();
  let   sent = 0;

  console.log(`\n⏰ [${now.toLocaleTimeString('ar')}] فحص التذكيرات — ${_customers.length} عميل`);

  for (const c of _customers) {
    if (c.status !== 'active') continue;
    if (!c.whatsapp)           continue;

    const endMs  = new Date(c.endDate).getTime();
    const diffMs = endMs - now.getTime();
    const days   = Math.ceil(diffMs / 86400000);

    /* للاشتراكات القصيرة (دقائق): تحقق من الفارق بالدقائق أيضاً */
    const diffMin = diffMs / 60000; /* الفارق بالدقائق */

    /* يُرسَل تذكير في الحالات التالية:
       - ينتهي خلال 3 أيام بالضبط
       - ينتهي خلال 0-1 يوم (شامل الدقائق القصيرة)
       - اشتراكات الاختبار: إذا الفارق بين -60 و 1440 دقيقة */
    let type = null;
    if (days === 3)                                   type = '3d';
    else if (diffMin >= -60 && diffMin <= 1440)       type = '1d'; /* ينتهي قريباً أو منذ ساعة */

    if (!type) continue;

    const key = _reminderKey(c.id, type);
    if (_sentReminders.has(key)) continue;

    /* إرسال الرسالة */
    try {
      const clean  = String(c.whatsapp).replace(/\D/g, '');
      if (!clean) continue;

      const chatId  = clean + '@c.us';
      const message = buildMessage(c, days);

      await client.sendMessage(chatId, message);
      _sentReminders.add(key);
      sent++;
      console.log(`  ✅ تذكير → ${c.name} (${clean})`);

      /* تأخير بسيط بين الرسائل */
      await new Promise(r => setTimeout(r, 1500));
    } catch (err) {
      console.error(`  ❌ فشل → ${c.name}:`, err.message);
    }
  }

  if (sent > 0) {
    console.log(`  📤 أُرسل ${sent} تذكير بنجاح\n`);
    io.emit('reminders-sent', { count: sent, time: new Date().toISOString() });
  } else {
    console.log('  ✓ لا توجد تذكيرات معلّقة\n');
  }
}

/* تشغيل الجدولة بعد 30 ثانية من البدء ثم كل 5 دقائق */
setTimeout(() => {
  runReminderScheduler();
  setInterval(runReminderScheduler, REMINDER_INTERVAL_MS);
}, 30000);

/* ══════════════════════════════════════════════════════════
   فاحص انتهاء الاشتراكات (كل 30 ثانية)
   يُرسِل رسالة انتهاء واتساب ويُخطر المتصفح بالتحديث
══════════════════════════════════════════════════════════ */
const _expiryNotified = new Set(); /* key: customerId */

function buildExpiryMessage(customer) {
  const tpl = _storeSettings.expiryTemplate || DEFAULT_EXPIRY_TPL;
  return applyTemplate(tpl, customer, 0);
}

async function runExpiryChecker() {
  if (!isReady || _customers.length === 0) return;

  const now = new Date();

  for (const c of _customers) {
    if (c.status !== 'active') continue;
    if (!c.whatsapp)           continue;

    const endMs = new Date(c.endDate).getTime();
    if (endMs > now.getTime()) continue;          /* لم ينته بعد */
    if (_expiryNotified.has(c.id)) continue;       /* أُرسِل مسبقاً */

    /* الاشتراك انتهى للتو */
    _expiryNotified.add(c.id);

    console.log(`\n🔴 انتهى اشتراك: ${c.name}`);

    /* إخطار المتصفح بتحديث حالة العميل */
    io.emit('customer-expired', { id: c.id });

    /* إرسال رسالة واتساب */
    try {
      const clean = String(c.whatsapp).replace(/\D/g, '');
      if (!clean) continue;
      const msg = buildExpiryMessage(c);
      await client.sendMessage(clean + '@c.us', msg);
      console.log(`  ✅ رسالة انتهاء → ${c.name} (${clean})\n`);
      await new Promise(r => setTimeout(r, 1500));
    } catch (err) {
      console.error(`  ❌ فشل إرسال انتهاء → ${c.name}:`, err.message);
    }
  }
}

/* فحص كل 30 ثانية */
setInterval(runExpiryChecker, 30 * 1000);
/* فحص أوّلي بعد 5 ثوانٍ */
setTimeout(runExpiryChecker, 5000);

/* ══════════════════════════════════════════════════════════
   عميل واتساب
══════════════════════════════════════════════════════════ */
/* ── تحديد مسار Chrome ────────────────────────────────────── */
const fs = require('fs');
const CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  process.env.CHROME_PATH,
].filter(Boolean);

const chromePath = CHROME_PATHS.find(p => fs.existsSync(p));
if (chromePath) {
  console.log(`🌐 تم العثور على Chrome: ${chromePath}`);
} else {
  console.warn('⚠️  لم يُعثر على Chrome — تأكد من تثبيته');
}

const client = new Client({
  authStrategy: new LocalAuth({ clientId: 'crm-subscription' }),
  puppeteer: {
    headless: true,
    executablePath: chromePath,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--no-first-run',
      '--no-zygote',
      '--disable-gpu',
    ],
  },
});

client.on('qr', async (qr) => {
  qrAttempts++;
  isReady = false;
  console.log(`\n📱 QR Code جديد (محاولة ${qrAttempts}) — امسحه من إعدادات النظام`);
  qrcode.generate(qr, { small: true });

  try {
    currentQRImg = await QRCode.toDataURL(qr, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width : 280,
      color : { dark: '#1E1B4B', light: '#FFFFFF' },
    });
    /* إرسال QR لجميع المتصفحات المفتوحة */
    io.emit('wa-qr', { qr: currentQRImg, attempt: qrAttempts });
  } catch (e) {
    console.error('خطأ في توليد QR:', e.message);
  }
});

client.on('authenticated', () => {
  console.log('🔐 تم التحقق من الهوية');
});

client.on('ready', () => {
  isReady      = true;
  currentQRImg = null;
  qrAttempts   = 0;
  console.log('\n✅ واتساب متصل وجاهز!\n');
  io.emit('wa-ready', { connected: true });
});

client.on('auth_failure', (msg) => {
  console.error('❌ فشل التحقق:', msg);
  isReady = false;
  io.emit('wa-disconnected', { reason: 'auth_failure' });
});

client.on('disconnected', (reason) => {
  console.warn('⚠️  انقطع الاتصال:', reason);
  isReady      = false;
  currentQRImg = null;
  io.emit('wa-disconnected', { reason });
  /* إعادة الاتصال بعد 8 ثوانٍ */
  setTimeout(() => {
    console.log('🔄 إعادة تهيئة واتساب...');
    try { client.initialize(); } catch (e) { console.error(e.message); }
  }, 8000);
});

console.log('🚀 جارٍ تشغيل واتساب...');
client.initialize();

/* ══════════════════════════════════════════════════════════
   Socket.io — اتصالات المتصفح
══════════════════════════════════════════════════════════ */
io.on('connection', (socket) => {
  console.log('🌐 متصفح متصل:', socket.id);

  /* إرسال الحالة الحالية فور الاتصال */
  if (isReady) {
    socket.emit('wa-ready', { connected: true });
  } else if (currentQRImg) {
    socket.emit('wa-qr', { qr: currentQRImg, attempt: qrAttempts });
  } else {
    socket.emit('wa-loading', {});
  }

  socket.on('disconnect', () => {
    console.log('🔌 متصفح انقطع:', socket.id);
  });
});

/* ══════════════════════════════════════════════════════════
   API Endpoints
══════════════════════════════════════════════════════════ */

/* ─── GET /status ─────────────────────────────────────── */
app.get('/status', (_req, res) => {
  res.json({
    connected : isReady,
    hasQR     : !!currentQRImg,
    qrAttempts,
    customers : _customers.length,
  });
});

/* ─── POST /sync-customers ─── استقبال بيانات العملاء ─── */
app.post('/sync-customers', (req, res) => {
  const { customers, settings } = req.body;
  if (Array.isArray(customers)) {
    _customers = customers;
    console.log(`📋 تم استقبال ${_customers.length} عميل من المتصفح`);
  }
  if (settings) {
    _storeSettings = { ...settings };
  }
  res.json({ ok: true, count: _customers.length });
});

/* ─── POST /send ─── إرسال رسالة واحدة ──────────────── */
app.post('/send', async (req, res) => {
  if (!isReady) {
    return res.status(503).json({
      success: false,
      error  : 'واتساب غير متصل — امسح QR من الإعدادات',
    });
  }

  const { phone, message } = req.body;
  if (!phone || !message) {
    return res.status(400).json({ success: false, error: 'phone و message مطلوبان' });
  }

  const clean  = String(phone).replace(/\D/g, '');
  const chatId = clean + '@c.us';

  try {
    await client.sendMessage(chatId, message);
    console.log(`✅ رسالة → ${phone}`);
    res.json({ success: true, phone, timestamp: new Date().toISOString() });
  } catch (err) {
    console.error(`❌ فشل → ${phone}:`, err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

/* ─── POST /send-bulk ─── إرسال جماعي ───────────────── */
app.post('/send-bulk', async (req, res) => {
  if (!isReady) {
    return res.status(503).json({ success: false, error: 'واتساب غير متصل' });
  }

  const { messages } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ success: false, error: 'مصفوفة messages مطلوبة' });
  }

  const results = [];
  for (const { phone, message } of messages) {
    try {
      const clean  = String(phone).replace(/\D/g, '');
      const chatId = clean + '@c.us';
      await client.sendMessage(chatId, message);
      results.push({ phone, success: true });
      await new Promise(r => setTimeout(r, 1200));
    } catch (err) {
      results.push({ phone, success: false, error: err.message });
    }
  }

  res.json({ success: true, results });
});

/* ─── POST /disconnect ─── قطع الاتصال ──────────────── */
app.post('/disconnect', async (_req, res) => {
  try {
    await client.logout();
    isReady = false;
    io.emit('wa-disconnected', { reason: 'manual' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/* ─── POST /run-scheduler ─── تشغيل الجدولة فوراً (للاختبار) */
app.post('/run-scheduler', async (_req, res) => {
  if (!isReady) {
    return res.status(503).json({ success: false, error: 'واتساب غير متصل' });
  }
  console.log('🔄 تشغيل الجدولة يدوياً من المتصفح...');
  runReminderScheduler(); /* بدون await لأن الرد يكون فوري */
  res.json({ success: true, customers: _customers.length });
});

/* ─── POST /clear-reminders ─── مسح سجل الإرسال (للاختبار) */
app.post('/clear-reminders', (_req, res) => {
  const count = _sentReminders.size;
  _sentReminders.clear();
  console.log(`🗑️  مُسح سجل التذكيرات (${count} مفتاح)`);
  res.json({ success: true, cleared: count });
});

/* ─── GET * ─── الصفحة الرئيسية ──────────────────────── */
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/* ─── تشغيل السيرفر ──────────────────────────────────── */
server.listen(PORT, () => {
  console.log(`\n${'═'.repeat(50)}`);
  console.log(`  🌐 النظام يعمل على: http://localhost:${PORT}`);
  console.log(`  📱 افتح الرابط في المتصفح وسجّل الدخول`);
  console.log(`  ⚙️  اذهب للإعدادات لمسح QR Code واتساب`);
  console.log(`${'═'.repeat(50)}\n`);
});
