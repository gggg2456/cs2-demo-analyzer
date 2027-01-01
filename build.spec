# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec: one-folder desktop build (no console window)."""
from PyInstaller.utils.hooks import collect_submodules

block_cipher = None

datas = [
    ("frontend", "frontend"),
    ("assets", "assets"),
    ("VERSION", "."),
    ("data/pro_players.json", "data"),
    ("data/pro_teams.json", "data"),
    ("data/site_videos.json", "data"),
    ("data/utility_teach.json", "data"),
    ("data/utility_videos.json", "data"),
    ("data/music_box.json", "data"),
]

hiddenimports = [
    "app",
    "parse_full",
    "paths",
    "flask",
    "werkzeug",
    "jinja2",
    "click",
    "itsdangerous",
    "markupsafe",
    "webview",
    "webview.platforms.edgechromium",
    "webview.platforms.winforms",
    "clr_loader",
    "pythonnet",
    "clr",
    # analysis runs through server/ imports -> declare the heavy runtime deps explicitly
    "polars",
    "polars.polars",
    "awpy",
    "numpy",
    "scipy",
    "loguru",
    "demoparser2",
    "pandas",
    "pyarrow",
    "requests",
    "urllib3",
    "certifi",
    "PIL",
    "PIL.Image",
    "PIL.ImageDraw",
    "PIL.ImageFont",
]
hiddenimports += collect_submodules("webview")
hiddenimports += collect_submodules("awpy")
hiddenimports += collect_submodules("polars") if False else []  # polars submodules are C-backed

a = Analysis(
    ["desktop.py"],
    pathex=["server", "."],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter", "matplotlib", "matplotlib.tests", "IPython", "jupyter", "notebook",
        "pytest", "unittest", "pydoc_data", "docutils", "sphinx",
        "PyQt5", "PyQt6", "PySide2", "PySide6", "wx", "gtk",
    ],
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="CS2DemoAnalyzer",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    icon="assets/app.ico",
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="CS2DemoAnalyzer",
)