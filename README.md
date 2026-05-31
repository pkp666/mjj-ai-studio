# mjj-ai-studio

AI image and video workflow manager with a Flask backend and browser-based UI.

## Features

- Flask REST API for image, video, and workflow operations.
- Browser UI served from `index.html` with JavaScript modules under `js/`.
- Integrations for DeepSeek, GrsAI, Yunwu, PoloAI, and ComfyUI through environment-based configuration.
- Local runtime output directories are intentionally excluded from the repository.

## Quick Start

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
python backend.py
```

Open `http://localhost:5001` after the server starts.

## Configuration

Copy `.env.example` to `.env` and fill in the service keys and endpoints you use:

- `DEEPSEEK_API_KEY`
- `GRSAI_API_KEY`
- `YUNWU_GEMINI_API_KEY`
- `YUNWU_MJ_API_KEY`
- `POLOAI_API_KEY`
- `IMAGE_UPLOAD_SERVER`
- `CLOUD_COMFYUI_BASE`
- `COMFYUI_URL`

Do not commit `.env`, `config/settings.json`, Streamlit secrets, generated images, videos, uploads, or other runtime output.

## Security Notice

This repository was prepared for public release by removing hard-coded API keys from source files. Any key that was previously stored in local files should be treated as compromised and rotated at the provider before using this project again.

## License

MIT
