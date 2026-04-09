@echo off
chcp 65001 > nul
title نظام إدارة الاشتراكات — واتساب
color 0A

echo.
echo  ==========================================
echo   نظام إدارة الاشتراكات مع واتساب تلقائي
echo  ==========================================
echo.

:: التحقق من Node.js
node --version > nul 2>&1
if %errorlevel% neq 0 (
    echo  [خطأ] Node.js غير مثبت!
    echo  حمّله من: https://nodejs.org
    pause
    exit
)

echo  [1] فحص المكتبات...
if not exist "node_modules" (
    echo  [2] تثبيت المكتبات ^(أول مرة فقط — قد يأخذ بضع دقائق^)...
    npm install
    if %errorlevel% neq 0 (
        echo  [خطأ] فشل تثبيت المكتبات!
        pause
        exit
    )
)

echo.
echo  [3] تشغيل النظام...
echo.
echo  ==========================================
echo   افتح المتصفح على: http://localhost:3001
echo   ثم اذهب للإعدادات لمسح QR واتساب
echo  ==========================================
echo.

:: فتح المتصفح تلقائياً بعد 3 ثوانٍ
start /b timeout /t 3 /nobreak > nul ^& start http://localhost:3001

node server.js

pause
