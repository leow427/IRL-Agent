@echo off
rem IRL Agent launcher for Windows (PA-317, PA-336). It does what the irl script beside it does, and the reasons are
rem written there. It runs no program by its bare name, because cmd looks in the current folder before PATH.
rem
rem Arguments and paths are read as !NAME! only. cmd fills those in after it has read the line, so a character such as
rem an ampersand, a percent sign or an exclamation mark in them does nothing. The one exception is the line below that
rem stores the arguments, where cmd reads them a second time, as in every .cmd file: a special character that was typed
rem with a caret and without quotes takes effect there. In quotes it does not.
setlocal EnableExtensions DisableDelayedExpansion
rem After an update the first start hands its arguments over in IRL_ARGS, because cmd would read them once more here.
if not defined IRL_UPDATED set IRL_ARGS=%*
call :irl_locate
setlocal EnableDelayedExpansion
if not defined IRL_HOME set "IRL_HOME=!IRL_DEFAULT_HOME!"

set IRL_QUOTE="
set "IRL_REST=!IRL_ARGS!"
call :irl_next
set "IRL_ARG1=!IRL_ARG!"

rem These two names would run OpenCode's own update.
set "IRL_UPDATE="
for %%C in (upgrade update) do if "!IRL_ARG1!"=="%%C" set "IRL_UPDATE=1"
if defined IRL_UPDATE (
  >&2 echo Run irl-update to update IRL Agent.
  exit /b 1
)

rem Any other first argument may open the full client. The names are every subcommand and alias of OpenCode v2.5.1, to
rem recheck when the pin is raised.
set "IRL_FULL=1"
for %%C in (uninstall acp api debug auth login mcp plugin models stats mini run session service reload machine pair serve --version -v --help -h) do if "!IRL_ARG1!"=="%%C" set "IRL_FULL="

rem An update that stops while it replaces the updater leaves the earlier one under this name.
if defined IRL_FULL if not exist "!IRL_HOME!\bin\irl-update.exe" if exist "!IRL_HOME!\bin\irl-update.exe.old" ren "!IRL_HOME!\bin\irl-update.exe.old" irl-update.exe >nul 2>&1

if "!IRL_ARG1!"=="report" goto irl_report

rem The full client first installs a newer release (D-64). An update replaces this file, and cmd has read the whole block
rem before it starts. Its last line has no call, so nothing here runs after the installed launcher, which starts OpenCode.
if defined IRL_FULL if not defined IRL_UPDATED if exist "!IRL_HOME!\bin\irl-update.exe" (
  "!IRL_HOME!\bin\irl-update.exe" --auto <nul >&2
  set "IRL_UPDATED=1"
  "!IRL_HOME!\bin\irl.cmd"
)
set "IRL_UPDATED="

rem The person's own values. cmd cannot hold an empty variable, so an unset one is not recorded.
for %%N in (XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME OPENCODE_CONFIG_DIR OPENCODE_CONFIG OPENCODE_CONFIG_CONTENT OPENCODE_CLI_CONFIG_CONTENT OPENCODE_DB OPENCODE_FLAGS OPENCODE_MODELS_URL OPENCODE_MODELS_PATH OPENCODE_CONFIG_PROJECT_DISABLE) do (
  set "IRL_ORIGINAL_%%N=!%%N!"
  set "%%N="
)

set "OPENCODE_CONFIG_DIR=!IRL_HOME!\config"
set "XDG_DATA_HOME=!IRL_HOME!\data"
set "XDG_STATE_HOME=!IRL_HOME!\state"
set "XDG_CACHE_HOME=!IRL_HOME!\cache"
set "IRL_DATA_DIR=!IRL_HOME!\data\irl"
set "OPENCODE_DISABLE_AUTOUPDATE=1"
set "OPENCODE_DISABLE_MODELS_FETCH=1"
set "OPENCODE_DISABLE_PROJECT_CONFIG=1"
set "OPENCODE_DISABLE_CLAUDE_CODE=1"

rem Only the full client loads a repository's plugins.
set "IRL_FOUND="
if defined IRL_FULL call :irl_look

rem The console, where the plugin writes while a run waits in line. The write fails for a run without one, and the
rem variable alone tells the plugin that no card can be shown.
set "IRL_RUN_TTY="
if "!IRL_ARG1!"=="run" set "IRL_RUN_TTY=\\.\CONOUT$"
rem These show no card either (PA-442).
set "IRL_NO_CARD="
for %%C in (mini acp) do if "!IRL_ARG1!"=="%%C" set "IRL_NO_CARD=1"

rem The commands that refuse --standalone.
set "IRL_FLAG=--standalone"
set "IRL_ARG2="
for %%C in (mcp plugin debug acp) do if "!IRL_ARG1!"=="%%C" (
  call :irl_next
  set "IRL_ARG2=!IRL_ARG!"
)
for %%C in ("plugin add" "plugin remove" "debug paths" "acp ") do if "!IRL_ARG1! !IRL_ARG2!"==%%C set "IRL_FLAG="
if "!IRL_ARG1! !IRL_ARG2!"=="mcp add" call :irl_mcp_add

if not exist "!IRL_HOME!\opencode\{{OPENCODE_VERSION}}\opencode.exe" (
  >&2 echo IRL Agent cannot start, because OpenCode is missing. Run irl-update to install it again, or irl report to tell an admin.
  exit /b 1
)

rem One line, which cmd has read in full before OpenCode starts, so an update can replace this file while it runs.
call :irl_confirm && "!IRL_HOME!\opencode\{{OPENCODE_VERSION}}\opencode.exe" !IRL_FLAG! !IRL_ARGS! & exit /b !ERRORLEVEL!

rem irl report (PA-517). Not in one block: an exit in a block inside another loses its code.
:irl_report
if not exist "!IRL_HOME!\bin\irl-update.exe" (
  >&2 echo irl report needs irl-update.exe, which is missing. Tell an admin of the lab, and install IRL Agent again.
  exit /b 1
)
"!IRL_HOME!\bin\irl-update.exe" --report
exit /b !ERRORLEVEL!

rem IRL_HOME is the folder above this file's own. In a subroutine cmd knows that folder also when the command was quoted.
:irl_locate
for %%I in ("%~dp0..") do set "IRL_DEFAULT_HOME=%%~fI"
exit /b 0

rem Moves the next argument from IRL_REST to IRL_ARG, without its quotes. cmd's own reading would also split at a comma,
rem a semicolon or an equals sign, which OpenCode does not do.
:irl_next
set "IRL_ARG="
set "IRL_QUOTED="
:irl_next_skip
if defined IRL_REST if "!IRL_REST:~0,1!"==" " (
  set "IRL_REST=!IRL_REST:~1!"
  goto irl_next_skip
)
:irl_next_char
if not defined IRL_REST exit /b 0
set "IRL_CHAR=!IRL_REST:~0,1!"
set "IRL_REST=!IRL_REST:~1!"
if "!IRL_CHAR!"=="!IRL_QUOTE!" (
  if defined IRL_QUOTED (set "IRL_QUOTED=") else set "IRL_QUOTED=1"
  goto irl_next_char
)
if "!IRL_CHAR!"==" " if not defined IRL_QUOTED exit /b 0
set "IRL_ARG=!IRL_ARG!!IRL_CHAR!"
goto irl_next_char

rem Adds --global to mcp add, unless the person's own comes before the -- that starts the server's command.
:irl_mcp_add
set "IRL_TAIL=!IRL_REST!"
set "IRL_GLOBAL= --global"
:irl_mcp_add_next
if not defined IRL_REST goto irl_mcp_add_done
call :irl_next
if "!IRL_ARG!"=="--" goto irl_mcp_add_done
if "!IRL_ARG!"=="--global" set "IRL_GLOBAL="
goto irl_mcp_add_next
:irl_mcp_add_done
set "IRL_FLAG="
set "IRL_ARGS=mcp add!IRL_GLOBAL! !IRL_TAIL!"
exit /b 0

rem Looks for plugins from the current folder, and from every folder that an argument names, since OpenCode changes to it.
rem The walk changes folders and never builds a path, so a path may hold any character.
:irl_look
rem A variable named CD would hide the current folder.
set "CD="
call :irl_walk
set "IRL_REST=!IRL_ARGS!"
:irl_look_next
if not defined IRL_REST exit /b 0
call :irl_next
if not defined IRL_ARG goto irl_look_next
set "IRL_ARG=!IRL_ARG:/=\!"
pushd "!IRL_ARG!" 2>nul || goto irl_look_next
call :irl_walk
popd
goto irl_look_next

rem Checks the current folder and those above it up to the nearest one that holds .git or .hg, or the current folder alone
rem outside a repository. A step up that changes nothing means the top was reached.
:irl_walk
set "IRL_ROOT=!CD!"
pushd .
:irl_walk_root
if exist .git goto irl_walk_found
if exist .hg goto irl_walk_found
set "IRL_AT=!CD!"
cd .. 2>nul
if not "!CD!"=="!IRL_AT!" goto irl_walk_root
goto irl_walk_start
:irl_walk_found
set "IRL_ROOT=!CD!"
:irl_walk_start
popd
pushd .
:irl_walk_up
call :irl_check
if "!CD!"=="!IRL_ROOT!" goto irl_walk_done
set "IRL_AT=!CD!"
cd .. 2>nul
if not "!CD!"=="!IRL_AT!" goto irl_walk_up
:irl_walk_done
popd
exit /b 0

rem Notes the plugins folder of the current folder when it holds a folder, hidden or not. No name holds a slash, so eol
rem skips none.
:irl_check
if not exist .opencode\plugins\ exit /b 0
pushd .opencode\plugins 2>nul || exit /b 0
set "IRL_HOLDS="
for /f "eol=/ delims=" %%P in ('dir /b /ad 2^>nul') do set "IRL_HOLDS=1"
if defined IRL_HOLDS (
  set "IRL_FOUND=1"
  >&2 echo !CD!
)
popd
exit /b 0

rem Asks when plugins were found, and fails without a yes.
:irl_confirm
if not defined IRL_FOUND exit /b 0
set "IRL_ANSWER="
(
  >&2 set /p "IRL_ANSWER=This folder holds OpenCode plugins that would run with your rights. Start IRL Agent anyway? [y/N] "
  if "!IRL_ANSWER!"=="y" exit /b 0
  exit /b 1
)
