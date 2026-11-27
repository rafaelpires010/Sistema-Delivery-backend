@echo off
title Bevon - Agente de Impressao
cd /d "%~dp0"
echo Agente de impressao da loja. Pode minimizar esta janela, mas NAO feche.
echo.
node agente.js
echo.
echo O agente parou. Veja o motivo acima e em agente.log
pause
