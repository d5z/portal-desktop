@echo off
setlocal
if "%HEART_PORTAL_SANDBOX%"=="1" (
  set "PNPM_CONFIG_NODE_LINKER=hoisted"
  set "PNPM_CONFIG_PACKAGE_IMPORT_METHOD=copy"
)
"%~dp0node.exe" --require "%~dp0pnpm-paths.cjs" "%~dp0..\..\pnpm\bin\pnpm.mjs" %*
