@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Встановіть Node.js з https://nodejs.org та запустіть файл ще раз. & pause & exit /b)
if not exist node_modules call npm install
if not exist .env (
  copy .env.example .env >nul
  echo Вставте свій ANTHROPIC_API_KEY у відкритий файл, збережіть і закрийте Блокнот.
  notepad .env
)
start "" cmd /c "timeout /t 3 >nul & start http://localhost:3000"
node server.js
pause
