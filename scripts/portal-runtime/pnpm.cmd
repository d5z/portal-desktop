@echo off
setlocal
if "%HEART_PORTAL_SANDBOX%"=="1" (
  rem A store under the project avoids pnpm's global project-registration junction.
  set "PNPM_CONFIG_STORE_DIR=node_modules/.pnpm-store"
  set "PNPM_CONFIG_NODE_LINKER=hoisted"
  set "PNPM_CONFIG_PACKAGE_IMPORT_METHOD=copy"
)
"%~dp0node.exe" --require "%~dp0pnpm-paths.cjs" "%~dp0..\..\pnpm\bin\pnpm.mjs" %*
