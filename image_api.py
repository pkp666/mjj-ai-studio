import base64
import time
import uuid
from pathlib import Path

import requests
from PIL import Image

from config_store import get_setting


YUNWU_HOST = "https://yunwu.ai"
IMAGE_UPLOAD_SERVER = "http://43.143.145.118:8085"
TIMEOUT = 600
POLL_INTERVAL = 15
MAX_RETRY_ATTEMPTS = 3
RETRY_DELAY = 5
GPT_IMAGE_MODEL = "gpt-image-2-all"

LEGACY_GPT_ALIASES = {
    "gpt-image",
    "gptimage2-all",
    "gpt-image-2",
    "gpt-image-1.5",
    "sora-image",
}

IMAGE_SIZE_MAP = {
    "1:1": "1024x1024",
    "16:9": "1536x864",
    "9:16": "864x1536",
    "2:3": "1024x1536",
    "3:2": "1536x1024",
    "3:4": "1024x1365",
    "4:3": "1365x1024",
}


def _setting_first(*keys, default=""):
    for key in keys:
        value = get_setting(key)
        if value:
            return value
    return default


def _yunwu_image_key():
    return _setting_first("yunwu_image_api_key", "yunwu_gemini_api_key", default="")


def _yunwu_mj_key():
    return _setting_first("yunwu_mj_api_key", "yunwu_image_api_key", "yunwu_gemini_api_key", default="")


def _yunwu_host():
    return get_setting("yunwu_host", YUNWU_HOST).rstrip("/")


def normalize_image_model(model):
    value = (model or GPT_IMAGE_MODEL).strip()
    lower = value.lower()
    if "banana" in lower:
        raise ValueError("香蕉模型已下线，请使用 gpt-image-2-all")
    if lower == GPT_IMAGE_MODEL or lower in LEGACY_GPT_ALIASES:
        return GPT_IMAGE_MODEL
    return value


def normalize_image_size(size):
    value = str(size or "1024x1024").strip()
    return IMAGE_SIZE_MAP.get(value, value)


def download_image(url, save_path=None):
    if not save_path:
        suffix = Path(str(url).split("?")[0]).suffix or ".png"
        save_path = str(Path("images/downloads") / f"{uuid.uuid4().hex}{suffix}")

    last_error = None
    for attempt in range(1, MAX_RETRY_ATTEMPTS + 1):
        try:
            response = requests.get(url, timeout=120, stream=True)
            response.raise_for_status()

            output_path = Path(save_path)
            output_path.parent.mkdir(parents=True, exist_ok=True)
            with output_path.open("wb") as f:
                for chunk in response.iter_content(chunk_size=8192):
                    if chunk:
                        f.write(chunk)
            return str(output_path)
        except Exception as exc:
            last_error = exc
            if attempt < MAX_RETRY_ATTEMPTS:
                time.sleep(3)

    raise Exception(f"图片下载失败: {last_error}")


def upload_image_to_server(image_path):
    upload_server = get_setting("image_upload_server", IMAGE_UPLOAD_SERVER)
    upload_url = f"{upload_server.rstrip('/')}/upload/image"

    suffix = Path(image_path).suffix.lower()
    mime_types = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
    }
    mime_type = mime_types.get(suffix, "image/png")

    with open(image_path, "rb") as f:
        response = requests.post(
            upload_url,
            files={"image": (Path(image_path).name, f, mime_type)},
            headers={"ngrok-skip-browser-warning": "true"},
            timeout=60,
        )
    response.raise_for_status()
    result = response.json()
    image_url = result.get("url") or result.get("data", {}).get("url")
    if not image_url:
        raise Exception(f"中转服务未返回图片 URL: {result}")
    return image_url


def image_to_base64(image_path):
    suffix = Path(image_path).suffix.lower()
    mime_types = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
    }
    mime_type = mime_types.get(suffix, "image/png")
    with open(image_path, "rb") as f:
        encoded = base64.b64encode(f.read()).decode("utf-8")
    return f"data:{mime_type};base64,{encoded}"


def compress_image_if_needed(image_path, max_size_kb=800):
    source = Path(image_path)
    if source.stat().st_size / 1024 <= max_size_kb:
        return str(source)

    image = Image.open(source)
    if image.mode == "RGBA":
        image = image.convert("RGB")

    output = source.parent / f"compressed_{source.stem}.jpg"
    quality = 88
    while quality >= 35:
        image.save(output, "JPEG", quality=quality, optimize=True)
        if output.stat().st_size / 1024 <= max_size_kb:
            return str(output)
        quality -= 10
    return str(output)


class YunwuGPTImageAPI:
    def __init__(self, api_key=None, progress_callback=None):
        self.api_key = api_key or _yunwu_image_key()
        self.host = _yunwu_host()
        self.progress_callback = progress_callback

    def generate(self, prompt, model=GPT_IMAGE_MODEL, size="1024x1024", reference_urls=None,
                 reference_images=None, save_path=None, **kwargs):
        model = normalize_image_model(model)
        if model != GPT_IMAGE_MODEL:
            raise ValueError(f"只支持 {GPT_IMAGE_MODEL}")
        if not prompt or not str(prompt).strip():
            raise ValueError("缺少提示词")
        if reference_images and not reference_urls:
            reference_urls = [upload_image_to_server(path) for path in reference_images]

        payload = {
            "model": GPT_IMAGE_MODEL,
            "prompt": prompt,
            "size": normalize_image_size(size),
            "n": 1,
        }
        if reference_urls:
            payload["image"] = reference_urls

        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        response = requests.post(
            f"{self.host}/v1/images/generations",
            json=payload,
            headers=headers,
            timeout=TIMEOUT,
        )
        response.raise_for_status()
        result = response.json()
        data = result.get("data") or []
        if not data:
            raise Exception(f"云雾未返回图片: {result}")

        first = data[0]
        if first.get("url"):
            return download_image(first["url"], save_path)
        if first.get("b64_json"):
            if not save_path:
                save_path = f"temp_{uuid.uuid4().hex[:8]}.png"
            output = Path(save_path)
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(base64.b64decode(first["b64_json"]))
            return str(output)
        raise Exception(f"云雾图片响应缺少 url/b64_json: {result}")


class YunwuMJAPI:
    def __init__(self, api_key=None, progress_callback=None):
        self.api_key = api_key or _yunwu_mj_key()
        self.host = _yunwu_host()
        self.progress_callback = progress_callback

    def generate(self, prompt=None, model="midjourney", reference_images=None,
                 save_path=None, action=None, task_id=None, button_index=1,
                 custom_id=None, **kwargs):
        bot_type = kwargs.get("botType") or ("NIJI_JOURNEY" if model == "niji" else "MID_JOURNEY")
        reference_images = list(reference_images or [])

        reference_urls = kwargs.get("reference_urls") or []
        if reference_urls and not reference_images:
            temp_dir = Path("temp_mj")
            temp_dir.mkdir(exist_ok=True)
            for url in reference_urls:
                local_path = temp_dir / f"ref_{uuid.uuid4().hex}.png"
                reference_images.append(download_image(url, str(local_path)))

        if action in {"upsample", "variation"}:
            if not task_id:
                raise ValueError(f"{action} 需要 task_id")
            if custom_id:
                return self._action_with_custom_id(task_id, custom_id, save_path)
            return self._action(task_id, action, int(button_index or 1), save_path)
        if action == "reroll":
            if not task_id:
                raise ValueError("reroll 需要 task_id")
            return self._reroll(task_id, save_path)
        if action == "blend":
            if len(reference_images) < 2:
                raise ValueError("blend 至少需要 2 张参考图")
            return self._blend(reference_images, save_path, bot_type)
        if action == "describe":
            if not reference_images:
                raise ValueError("describe 需要 1 张参考图")
            return self._describe(reference_images[0], save_path, bot_type)
        if not prompt:
            raise ValueError("imagine 需要 prompt")
        return self._imagine(prompt, reference_images, save_path, bot_type)

    def _headers(self):
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

    def _submit(self, path, payload, save_path):
        response = requests.post(
            f"{self.host}{path}",
            json=payload,
            headers=self._headers(),
            timeout=180,
        )
        response.raise_for_status()
        result = response.json()

        if result.get("code") == 1 and result.get("result"):
            task_id = result["result"]
            task_result = self._poll_result(task_id, save_path)
            return {
                "success": True,
                "image_path": task_result.get("local_path"),
                "image_url": task_result.get("image_url"),
                "task_id": task_id,
                "buttons": task_result.get("buttons", []),
                "progress": task_result.get("progress"),
                "description": task_result.get("task_info", {}).get("prompt"),
            }

        data = result.get("data") or []
        if data and data[0].get("url"):
            local_path = download_image(data[0]["url"], save_path)
            return {
                "success": True,
                "image_path": local_path,
                "image_url": data[0]["url"],
                "task_id": None,
                "buttons": [],
            }

        raise Exception(f"MJ 提交失败: {result.get('description') or result}")

    def _imagine(self, prompt, reference_images, save_path, bot_type):
        base64_array = [image_to_base64(path) for path in reference_images]
        payload = {
            "botType": bot_type,
            "prompt": prompt,
            "base64Array": base64_array,
            "notifyHook": "",
            "state": "",
        }
        return self._submit("/mj/submit/imagine", payload, save_path)

    def _blend(self, image_paths, save_path, bot_type):
        payload = {
            "botType": bot_type,
            "base64Array": [image_to_base64(path) for path in image_paths],
            "dimensions": "SQUARE",
            "notifyHook": "",
            "state": "",
        }
        return self._submit("/mj/submit/blend", payload, save_path)

    def _describe(self, image_path, save_path, bot_type):
        payload = {
            "botType": bot_type,
            "base64": image_to_base64(image_path),
            "notifyHook": "",
            "state": "",
        }
        result = self._submit("/mj/submit/describe", payload, save_path)
        if not result.get("image_path"):
            result["image_path"] = image_path
        return result

    def _get_task(self, task_id):
        response = requests.get(
            f"{self.host}/mj/task/{task_id}/fetch",
            headers={"Authorization": f"Bearer {self.api_key}"},
            timeout=60,
        )
        response.raise_for_status()
        return response.json()

    def _find_button_custom_id(self, task_id, action_type, button_index=None):
        task = self._get_task(task_id)
        buttons = task.get("buttons") or []
        if action_type == "reroll":
            for button in buttons:
                custom_id = button.get("customId", "")
                if "reroll" in custom_id:
                    return custom_id
            raise Exception("未找到 Reroll 按钮")

        prefix = "U" if action_type == "upsample" else "V"
        target = f"{prefix}{button_index}"
        for button in buttons:
            if button.get("label") == target:
                return button.get("customId")
        available = [button.get("label") or button.get("customId") for button in buttons]
        raise Exception(f"未找到按钮 {target}，可用按钮: {available}")

    def _submit_action(self, task_id, custom_id, save_path):
        payload = {
            "chooseSameChannel": True,
            "customId": custom_id,
            "taskId": task_id,
            "notifyHook": "",
            "state": "",
        }
        return self._submit("/mj/submit/action", payload, save_path)

    def _action(self, task_id, action_type, button_index, save_path):
        time.sleep(3)
        custom_id = self._find_button_custom_id(task_id, action_type, button_index)
        return self._submit_action(task_id, custom_id, save_path)

    def _action_with_custom_id(self, task_id, custom_id, save_path):
        time.sleep(3)
        return self._submit_action(task_id, custom_id, save_path)

    def _reroll(self, task_id, save_path):
        time.sleep(3)
        custom_id = self._find_button_custom_id(task_id, "reroll")
        return self._submit_action(task_id, custom_id, save_path)

    def _poll_result(self, task_id, save_path):
        started = time.time()
        last_progress = None
        while True:
            if time.time() - started > TIMEOUT:
                raise TimeoutError(f"MJ 生成超时: {task_id}")

            task = self._get_task(task_id)
            status = task.get("status")
            progress = task.get("progress", "0%")
            if progress != last_progress and self.progress_callback:
                try:
                    self.progress_callback(progress)
                except Exception:
                    pass
                last_progress = progress

            if status == "SUCCESS":
                image_url = task.get("imageUrl")
                local_path = download_image(image_url, save_path) if image_url else None
                return {
                    "local_path": local_path,
                    "image_url": image_url,
                    "buttons": task.get("buttons", []),
                    "progress": progress,
                    "task_info": task,
                }
            if status == "FAILURE":
                raise Exception(task.get("failReason") or "MJ 生成失败")
            time.sleep(POLL_INTERVAL)


MODEL_CONFIG = {
    GPT_IMAGE_MODEL: {
        "platforms": [{"name": "yunwu-image", "model": GPT_IMAGE_MODEL, "priority": 1}],
        "supports": ["text2img", "img2img"],
    },
    "midjourney": {
        "platforms": [{"name": "yunwu-mj", "model": "midjourney", "priority": 1}],
        "supports": ["text2img", "img2img", "imagine", "blend", "describe", "upsample", "variation", "reroll"],
    },
    "niji": {
        "platforms": [{"name": "yunwu-mj", "model": "niji", "priority": 1}],
        "supports": ["text2img", "img2img", "imagine", "blend", "describe", "upsample", "variation", "reroll"],
    },
}

PLATFORM_CAPABILITIES = {
    "yunwu-image": {"uses_url": True, "uses_base64": False},
    "yunwu-mj": {"uses_url": False, "uses_base64": True},
}


class SmartImageRouter:
    def __init__(self, progress_callback=None):
        self.progress_callback = progress_callback
        self.platform_instances = {}

    def _get_platform_instance(self, platform_name):
        if platform_name not in self.platform_instances:
            if platform_name == "yunwu-image":
                self.platform_instances[platform_name] = YunwuGPTImageAPI(progress_callback=self.progress_callback)
            elif platform_name == "yunwu-mj":
                self.platform_instances[platform_name] = YunwuMJAPI(progress_callback=self.progress_callback)
            else:
                raise ValueError(f"不支持的平台: {platform_name}")
        return self.platform_instances[platform_name]

    def _detect_action_type(self, **kwargs):
        if kwargs.get("action"):
            return kwargs["action"]
        if kwargs.get("reference_urls") or kwargs.get("reference_images"):
            return "img2img"
        return "text2img"

    def _get_model_platforms(self, model_name, action_type):
        lower = (model_name or GPT_IMAGE_MODEL).lower()
        if "banana" in lower:
            raise ValueError("香蕉模型已下线，请使用 gpt-image-2-all")
        if lower in LEGACY_GPT_ALIASES or lower == GPT_IMAGE_MODEL:
            lower = GPT_IMAGE_MODEL

        if lower not in MODEL_CONFIG:
            raise ValueError(f"不支持的模型: {model_name}")

        config = MODEL_CONFIG[lower]
        if action_type not in config["supports"]:
            raise ValueError(f"模型 {model_name} 不支持操作 {action_type}")
        return sorted(config["platforms"], key=lambda item: item["priority"]), config

    def _prepare_params(self, platform_name, **kwargs):
        params = kwargs.copy()
        capabilities = PLATFORM_CAPABILITIES[platform_name]

        if capabilities.get("uses_url") and params.get("reference_images"):
            params["reference_urls"] = [upload_image_to_server(path) for path in params["reference_images"]]
            params["reference_images"] = None
        if capabilities.get("uses_base64") and params.get("reference_urls"):
            temp_paths = []
            for url in params["reference_urls"]:
                temp_paths.append(download_image(url))
            params["reference_images"] = temp_paths
            params["reference_urls"] = None
        return params

    def generate(self, prompt=None, model=GPT_IMAGE_MODEL, **kwargs):
        action_type = self._detect_action_type(**kwargs)
        platforms, _ = self._get_model_platforms(model, action_type)
        last_error = None

        for platform in platforms:
            try:
                params = self._prepare_params(platform["name"], **kwargs)
                params["model"] = platform["model"]
                params["prompt"] = prompt
                return self._get_platform_instance(platform["name"]).generate(**params)
            except Exception as exc:
                last_error = exc
        raise Exception(f"图片生成失败: {last_error}")


class ImageGenerator:
    def __init__(self, platform=None, progress_callback=None):
        if platform in (None, "smart"):
            self.api = SmartImageRouter(progress_callback=progress_callback)
            self.mode = "smart"
        elif platform in {"yunwu-image", "gpt-image"}:
            self.api = YunwuGPTImageAPI(progress_callback=progress_callback)
            self.mode = "direct"
        elif platform == "yunwu-mj":
            self.api = YunwuMJAPI(progress_callback=progress_callback)
            self.mode = "direct"
        else:
            raise ValueError(f"不支持的平台: {platform}")

    def generate(self, prompt=None, model=GPT_IMAGE_MODEL, **kwargs):
        return self.api.generate(prompt=prompt, model=model, **kwargs)


__all__ = [
    "ImageGenerator",
    "SmartImageRouter",
    "YunwuGPTImageAPI",
    "YunwuMJAPI",
    "upload_image_to_server",
    "download_image",
    "image_to_base64",
    "compress_image_if_needed",
    "normalize_image_model",
]
