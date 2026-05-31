import json
import os
from pathlib import Path


CONFIG_PATH = Path(__file__).parent / "config" / "settings.json"

SECRET_FIELDS = {
    "deepseek_api_key",
    "grsai_api_key",
    "yunwu_gemini_api_key",
    "yunwu_mj_api_key",
    "poloai_api_key",
}

DEFAULT_CONFIG = {
    "public_base_url": "http://localhost:5001",
    "default_llm_provider": "deepseek",
    "grsai_host": "https://grsai.dakka.com.cn",
    "yunwu_host": "https://yunwu.ai",
    "poloai_host": "https://poloai.top",
    "image_upload_server": "http://43.143.145.118:8085",
    "cloud_comfyui_base": "https://uu788958-76956e56c524.westd.seetacloud.com:8443",
    "local_comfyui_url": "http://127.0.0.1:8188",
    "comfyui_input_dir": "D:/gx/ComfyUI/input",
    "comfyui_output_dir": "D:/gx/ComfyUI/output",
    "deepseek_api_key": "",
    "grsai_api_key": "",
    "yunwu_gemini_api_key": "",
    "yunwu_mj_api_key": "",
    "poloai_api_key": "",
}

ENV_MAP = {
    "public_base_url": "MJJ_PUBLIC_BASE_URL",
    "deepseek_api_key": "DEEPSEEK_API_KEY",
    "grsai_api_key": "GRSAI_API_KEY",
    "grsai_host": "GRSAI_HOST",
    "yunwu_gemini_api_key": "YUNWU_GEMINI_API_KEY",
    "yunwu_mj_api_key": "YUNWU_MJ_API_KEY",
    "yunwu_host": "YUNWU_HOST",
    "poloai_api_key": "POLOAI_API_KEY",
    "poloai_host": "POLOAI_HOST",
    "image_upload_server": "IMAGE_UPLOAD_SERVER",
    "cloud_comfyui_base": "CLOUD_COMFYUI_BASE",
    "local_comfyui_url": "COMFYUI_URL",
    "comfyui_input_dir": "COMFYUI_INPUT_DIR",
    "comfyui_output_dir": "COMFYUI_OUTPUT_DIR",
}


def _read_file_config():
    if not CONFIG_PATH.exists():
        return {}
    try:
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def load_config():
    config = dict(DEFAULT_CONFIG)
    config.update(_read_file_config())
    for key, env_name in ENV_MAP.items():
        value = os.getenv(env_name)
        if value:
            config[key] = value
    return config


def get_setting(key, default=None):
    return load_config().get(key, default)


def masked_config():
    config = load_config()
    result = {}
    for key, value in config.items():
        if key in SECRET_FIELDS:
            result[key] = {
                "has_value": bool(value),
                "masked": _mask_secret(value),
            }
        else:
            result[key] = value
    return result


def save_config(updates):
    current = load_config()
    for key, value in (updates or {}).items():
        if key not in DEFAULT_CONFIG:
            continue
        if key in SECRET_FIELDS and (value is None or value == "" or value == "********"):
            continue
        current[key] = value

    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(
        json.dumps(current, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return current


def _mask_secret(value):
    if not value:
        return ""
    if len(value) <= 12:
        return "*" * len(value)
    return f"{value[:6]}...{value[-4:]}"
