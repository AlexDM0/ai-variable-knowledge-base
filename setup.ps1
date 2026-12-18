<#
setup.ps1 - install/verify the vkb tooling on Windows (corpus-independent).

  1. Bun >= 1.2 (offers the official installer)
  2. `bun install` (the React the page `vkb open` serves is built from), then `bun link` so the
     global `vkb` command works everywhere (incl. PATH check)
  3. Python 3 + the shared venv (.venv) with python-pptx / python-docx / extract-msg / openpyxl
     / pymupdf / pillow (the last two for the picture crops)
  4. pdftotext (poppler) for PDF extraction
  5. llama-server (llama.cpp) for dense retrieval, and - once it is there - the offer to download
     the default embedding model into ~/.vkb/models/. OPTIONAL, and the only step that never exits:
     `embedding_model` is `none` by default, so a corpus without it behaves exactly as it always
     has and `vkb search --hybrid` simply answers lexically and says so.

The macOS/Linux equivalent is setup.sh; the two must stay in step.
Working-directory setup (paths, config, CLAUDE.md, and the Claude skill and batch agent linked
into the working directory's own .claude\) is handled by `vkb init`.
Usage: powershell -ExecutionPolicy Bypass -File .\setup.ps1 [-InstructOnly]
#>
[CmdletBinding()]
param(
    [switch]$InstructOnly,   # never install anything, only report what is missing
    [switch]$FromInit        # invoked by `vkb init`, which continues on its own
)

$ErrorActionPreference = 'Stop'
# PowerShell 7.4+ turns a non-zero exit code from a native command into a terminating error when
# ErrorActionPreference is 'Stop'. This script checks exit codes itself (a failing probe is a
# normal outcome here), so that behaviour is switched off.
$PSNativeCommandUseErrorActionPreference = $false
# Windows PowerShell 5.1 still negotiates TLS 1.0 by default, which every installer host rejects.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Write-Ok    { param($Message) Write-Host "  [OK] $Message" -ForegroundColor Green }
function Write-Warn  { param($Message) Write-Host "  [--] $Message" -ForegroundColor Yellow }
function Write-Fail  { param($Message) Write-Host "  [!!] $Message" -ForegroundColor Red }
function Write-Step  { param($Message) Write-Host "`n$Message" -ForegroundColor White }

# Offer "prompt" -> $true to proceed. In -InstructOnly mode always declines.
function Confirm-Action {
    param($Prompt)
    if ($InstructOnly) { return $false }
    $answer = Read-Host "  $Prompt [y/N]"
    return ($answer -eq 'y' -or $answer -eq 'Y')
}

function Test-Command {
    param($Name)
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

# Run a command purely as a probe: all output discarded, a non-zero exit or a launch failure
# reported as $false rather than as a terminating error.
function Test-CommandSucceeds {
    param($Executable, [string[]]$Arguments)
    try {
        & $Executable @Arguments *> $null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

# --------------------------------------------------------------------------------------------
Write-Step "1/5 Bun"
$bunBinDirectory = Join-Path $env:USERPROFILE ".bun\bin"
if (Test-Path $bunBinDirectory) { $env:Path = "$bunBinDirectory;$env:Path" }

if (Test-Command bun) {
    $bunVersion = (bun --version).Trim()
    Write-Ok "bun $bunVersion found ($((Get-Command bun).Source))"
    try {
        if ([version]($bunVersion -replace '-.*$','') -lt [version]'1.2.0') {
            Write-Warn "bun >= 1.2 is recommended (you have $bunVersion) - consider: bun upgrade"
        }
    } catch { }
} else {
    Write-Fail "bun not found"
    if (Confirm-Action "Install Bun now via the official installer (irm https://bun.sh/install.ps1 | iex)?") {
        Invoke-RestMethod https://bun.sh/install.ps1 | Invoke-Expression
        if (Test-Path $bunBinDirectory) { $env:Path = "$bunBinDirectory;$env:Path" }
        if (-not (Test-Command bun)) {
            Write-Fail "bun still not found after install - open a new terminal and re-run .\setup.ps1"
            exit 1
        }
        Write-Ok "bun $(bun --version) installed"
    } else {
        Write-Fail "Bun is required. Install it from https://bun.sh and re-run .\setup.ps1"
        exit 1
    }
}

# --------------------------------------------------------------------------------------------
Write-Step "2/5 Dependencies and the global vkb command (bun install, bun link)"
# The page `vkb open` serves is built from React, which lives in node_modules like any dependency:
# without it `vkb open` cannot build its page, and `vkb init`'s label-first flow stops there. Run on
# every setup, so a checkout brought up to date with `git pull` gets what it now needs.
Push-Location $Here
try {
    bun install | Out-Null
    if ($LASTEXITCODE -eq 0) { Write-Ok "dependencies installed (bun install in $Here)" }
    else { Write-Fail "bun install failed - run it yourself in $Here; vkb open cannot build its page without it" }
} catch { Write-Fail "bun install failed - run it yourself in $Here; vkb open cannot build its page without it" }
try { bun link | Out-Null } catch { Write-Warn "bun link failed - you can still run: bun `"$Here\vkb.ts`" <command>" }
finally { Pop-Location }

if (Test-Command vkb) {
    Write-Ok "vkb is on your PATH ($((Get-Command vkb).Source))"
} else {
    Write-Warn "vkb linked, but $bunBinDirectory is not on your PATH in this shell"
    # The RAW registry value, not [Environment]::GetEnvironmentVariable: that call expands any
    # %VAR% in PATH, and writing the expansion back is how a user PATH silently gets corrupted.
    $environmentKey = 'HKCU:\Environment'
    $rawUserPath = (Get-Item -Path $environmentKey).GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    if ($rawUserPath -and ($rawUserPath.Split(';') -contains $bunBinDirectory)) {
        Write-Ok "Your user PATH already contains $bunBinDirectory - open a new terminal to pick it up"
    } elseif (Confirm-Action "Add $bunBinDirectory to your user PATH?") {
        $newUserPath = if ($rawUserPath) { "$rawUserPath;$bunBinDirectory" } else { $bunBinDirectory }
        Set-ItemProperty -Path $environmentKey -Name Path -Value $newUserPath -Type ExpandString
        Write-Ok "Added to your user PATH - takes effect in new terminals"
    } else {
        Write-Warn "Then use: bun `"$Here\vkb.ts`" <command>, or add $bunBinDirectory to PATH yourself"
    }
}

# --------------------------------------------------------------------------------------------
Write-Step "3/5 Python venv + extraction libraries"
# `python` on a clean Windows is often the Microsoft Store stub, which exits without doing
# anything; the py launcher is the reliable way to reach a real interpreter when it is present.
$pythonExecutable = $null
$pythonPrefixArguments = @()
if (Test-Command py) { $pythonExecutable = 'py'; $pythonPrefixArguments = @('-3') }
elseif (Test-Command python3) { $pythonExecutable = 'python3' }
elseif (Test-Command python) { $pythonExecutable = 'python' }
if (-not $pythonExecutable) {
    Write-Fail "Python 3 not found - install it (winget install Python.Python.3.12) and re-run .\setup.ps1"
    exit 1
}
$pythonCommandText = (@($pythonExecutable) + $pythonPrefixArguments) -join ' '

$venvDirectory = Join-Path $Here ".venv"
$venvPython = Join-Path $venvDirectory "Scripts\python.exe"
$packages = @('python-pptx', 'python-docx', 'extract-msg', 'openpyxl', 'pymupdf', 'pillow')
if (-not (Test-Path $venvPython)) {
    Write-Warn "vkb venv missing at $venvDirectory"
    if (Confirm-Action "Create it now ($pythonCommandText -m venv + pip install $($packages -join ' '))?") {
        & $pythonExecutable @pythonPrefixArguments -m venv $venvDirectory
        if (-not (Test-Path $venvPython)) { Write-Fail "venv creation failed - check the output above"; exit 1 }
        & $venvPython -m pip install --quiet @packages
    } else {
        Write-Fail "The venv is required for extraction (sync/extract). Create it with:"
        Write-Fail "  $pythonCommandText -m venv `"$venvDirectory`""
        Write-Fail "  `"$venvPython`" -m pip install $($packages -join ' ')"
        exit 1
    }
}

$importProbe = @('-c', 'import pptx, docx, extract_msg, openpyxl, pymupdf, PIL')
if (Test-CommandSucceeds $venvPython $importProbe) {
    Write-Ok "venv OK: $venvPython ($($packages -join ', '))"
} else {
    Write-Warn "venv exists but libraries are missing"
    if (Confirm-Action "Install them now (pip install $($packages -join ' '))?") {
        & $venvPython -m pip install --quiet @packages
        if (-not (Test-CommandSucceeds $venvPython $importProbe)) { Write-Fail "libraries still not importable after install"; exit 1 }
        Write-Ok "libraries installed"
    } else {
        Write-Fail "Extraction needs these libraries. Install with:"
        Write-Fail "  `"$venvPython`" -m pip install $($packages -join ' ')"
        exit 1
    }
}

# --------------------------------------------------------------------------------------------
Write-Step "4/5 pdftotext (poppler)"
if (Test-Command pdftotext) {
    Write-Ok "pdftotext found ($((Get-Command pdftotext).Source))"
} else {
    Write-Fail "pdftotext not found - PDF extraction would silently miss every PDF"
    $installed = $false
    if (Test-Command scoop) {
        if (Confirm-Action "Install poppler via Scoop now (scoop install poppler)?") {
            scoop install poppler
            $installed = $true
        }
    } elseif (Test-Command choco) {
        if (Confirm-Action "Install poppler via Chocolatey now (choco install poppler -y; needs an elevated shell)?") {
            choco install poppler -y
            $installed = $true
        }
    }
    # A fresh install lands in a directory this shell does not know about yet; pick up the
    # persisted PATH without dropping what this process already added.
    if ($installed) {
        $env:Path = $env:Path + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    }
    if (Test-Command pdftotext) {
        Write-Ok "poppler installed"
    } else {
        Write-Fail "pdftotext is required. Install poppler and make sure pdftotext.exe is on your PATH:"
        Write-Fail "  Scoop:      scoop install poppler"
        Write-Fail "  Chocolatey: choco install poppler"
        Write-Fail "  Manual:     https://github.com/oschwartz10612/poppler-windows/releases"
        Write-Fail "              (unzip, then add its Library\bin folder to PATH)"
        Write-Fail "Then open a new terminal and re-run .\setup.ps1"
        exit 1
    }
}

# --------------------------------------------------------------------------------------------
Write-Step "5/5 llama-server (llama.cpp) - optional, for dense retrieval"
# The one step here that NEVER exits, and setup.sh's step 5 says the same thing in bash. Every
# other tool above is required: without pdftotext a PDF is silently missed, which is a corpus that
# lies about itself. Dense retrieval is opt-in per corpus (`embedding_model`, `none` by default),
# so a machine without llama-server has a vkb that behaves exactly as it always has -
# `vkb search --hybrid` answers lexically, says so on one line, and exits 0. Failing setup over it
# would make an optional feature a required install.
# The model is offered here rather than left to `vkb embed install` for one reason: it is machine
# state, not corpus state - one GGUF in ~/.vkb/models/ serves every corpus on this device - so the
# machine-wide script is where it belongs, and `vkb embed install` needs no working directory for
# exactly that reason. `vkb init` asks the per-corpus question (whether to switch dense retrieval on)
# only when both halves are already here, so the download offered here is what makes that question
# answerable at all.
$DefaultEmbeddingModelId = 'qwen3-embedding-0.6b'
$VkbPrivateRoot = if ($env:VKB_HOME) { $env:VKB_HOME } else { Join-Path $HOME '.vkb' }
$DefaultEmbeddingModelFile = Join-Path (Join-Path $VkbPrivateRoot 'models') 'Qwen3-Embedding-0.6B-Q8_0.gguf'
if (Test-Command llama-server) {
    Write-Ok "llama-server found ($((Get-Command llama-server).Source))"
} else {
    Write-Warn "llama-server not found - dense retrieval (vkb search --hybrid, vkb coverage --hybrid) will be unavailable"
    $llamaInstalled = $false
    if (Test-Command winget) {
        if (Confirm-Action "Install llama.cpp via winget now (winget install ggml.llamacpp)?") {
            winget install ggml.llamacpp
            $llamaInstalled = $true
        }
    }
    # A fresh install lands in a directory this shell does not know about yet; pick up the
    # persisted PATH without dropping what this process already added. Same as the poppler step.
    if ($llamaInstalled) {
        $env:Path = $env:Path + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    }
    if (Test-Command llama-server) {
        Write-Ok "llama.cpp installed"
    } else {
        Write-Warn "Skipped or not on PATH. Everything else works without it; run 'vkb embed status' later to see"
        Write-Warn "  what is missing and how to install it. Manual: https://github.com/ggml-org/llama.cpp/releases"
    }
}
if (Test-Command llama-server) {
    if (Test-Path $DefaultEmbeddingModelFile) {
        Write-Ok "embedding model $DefaultEmbeddingModelId is already installed ($DefaultEmbeddingModelFile)"
    } elseif (Confirm-Action "Download the default embedding model $DefaultEmbeddingModelId now (639 MB, into ~/.vkb/models/)?") {
        # Never fatal: a download that fails leaves a machine with no model, which is the state this
        # step started in, and the command below is the one that retries it.
        & bun (Join-Path $Here 'vkb.ts') embed install $DefaultEmbeddingModelId
        if ($LASTEXITCODE -eq 0) {
            Write-Ok "embedding model $DefaultEmbeddingModelId installed"
        } else {
            Write-Warn "The model download did not complete - retry it later with: vkb embed install $DefaultEmbeddingModelId"
        }
    } else {
        Write-Warn "No embedding model downloaded - install it later with: vkb embed install $DefaultEmbeddingModelId"
    }
}

if ($FromInit) {
    Write-Host "`nTooling ready." -ForegroundColor White
} else {
    Write-Host "`nTooling ready. Next:  vkb init   (set up a working directory)" -ForegroundColor White
}
