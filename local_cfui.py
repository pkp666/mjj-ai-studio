"""
本地 ComfyUI API 调用
只负责调用本地的 ComfyUI (http://127.0.0.1:8188)
"""

import requests
import time
import uuid
import json
import shutil
from pathlib import Path
import urllib.parse
from config_store import get_setting

# ==================== 本地配置 ====================
COMFYUI_URL = "http://127.0.0.1:8188"
TIMEOUT = 500

WORKFLOW_DIR = Path(__file__).parent / "cfui_wf"
COMFYUI_INPUT_DIR = Path("")
COMFYUI_OUTPUT_DIR = Path("")


def comfyui_input_dir():
    return Path(get_setting("comfyui_input_dir", str(COMFYUI_INPUT_DIR)))


def comfyui_output_dir():
    return Path(get_setting("comfyui_output_dir", str(COMFYUI_OUTPUT_DIR)))

# ==================== 核心函数 ====================

def call_comfyui(workflow_json, timeout=None):
    """
    通用 ComfyUI 调用（本地）
    
    Args:
        workflow_json: 完整的工作流 JSON（已更新参数）
        timeout: 超时时间
    
    Returns:
        本地图片/视频路径
    """
    timeout = timeout or TIMEOUT
    
    # 1. 提交任务
    client_id = str(uuid.uuid4())
    payload = {"client_id": client_id, "prompt": workflow_json}
    
    headers = {
        "Content-Type": "application/json"
    }
    
    print(f"📤 提交任务到本地 ComfyUI...")
    response = requests.post(f"{COMFYUI_URL}/prompt", json=payload, headers=headers, timeout=30)
    response.raise_for_status()
    
    prompt_id = response.json().get("prompt_id")
    if not prompt_id:
        raise RuntimeError("未获取到 prompt_id")
    
    print(f"✅ 任务 ID: {prompt_id}")
    
    # 2. 轮询等待
    print(f"⏳ 等待生成...")
    start_time = time.time()
    
    while time.time() - start_time < timeout:
        time.sleep(2)
        
        hist_url = f"{COMFYUI_URL}/history/{urllib.parse.quote(prompt_id)}"
        hist_resp = requests.get(hist_url, headers=headers, timeout=10)
        
        if hist_resp.status_code == 200:
            history = hist_resp.json()
            
            if prompt_id in history:
                outputs = history[prompt_id].get("outputs", {})
                
                # 找到第一个图片/视频输出
                for node_output in outputs.values():
                    # 尝试图片
                    images = node_output.get("images", [])
                    if images:
                        filename = images[0]["filename"]
                        subfolder = images[0].get("subfolder", "")
                        print(f"✅ 生成完成！")
                        return download_output(filename, subfolder, "images")
                    
                    # 尝试视频
                    gifs = node_output.get("gifs", [])
                    if gifs:
                        filename = gifs[0]["filename"]
                        subfolder = gifs[0].get("subfolder", "")
                        print(f"✅ 生成完成！")
                        return download_output(filename, subfolder, "videos")
        
        if int(time.time() - start_time) % 10 == 0:
            print(f"   等待中... ({int(time.time() - start_time)}秒)")
    
    raise TimeoutError(f"超时 {timeout} 秒")


def download_output(filename, subfolder, output_type="images"):
    """
    下载生成的文件
    
    Args:
        filename: 文件名
        subfolder: 子文件夹
        output_type: 输出类型 ("images" 或 "videos")
    """
    filename_enc = urllib.parse.quote(filename)
    subfolder_enc = urllib.parse.quote(subfolder)
    download_url = f"{COMFYUI_URL}/view?filename={filename_enc}&subfolder={subfolder_enc}&type=output"
    
    print(f"⬇️ 下载文件...")
    response = requests.get(download_url, timeout=60)
    response.raise_for_status()
    
    # 保存到本地
    output_dir = Path(output_type) / "comfyui_output"
    output_dir.mkdir(parents=True, exist_ok=True)
    
    ext = Path(filename).suffix or (".mp4" if output_type == "videos" else ".png")
    local_path = output_dir / f"{uuid.uuid4().hex}{ext}"
    
    with open(local_path, "wb") as f:
        f.write(response.content)
    
    file_size = local_path.stat().st_size / 1024 / 1024
    print(f"✅ 已保存: {local_path}")
    print(f"   文件大小: {file_size:.2f} MB")
    return str(local_path)


# ==================== 便捷函数 ====================

def upscale_4x(input_image_path):
    """
    4x 图片放大（本地）
    
    Args:
        input_image_path: 输入图片路径
    
    Returns:
        输出图片路径
    """
    print(f"\n{'='*60}")
    print(f"📐 4x 图片放大")
    print(f"{'='*60}")
    print(f"📷 输入: {input_image_path}")
    
    # 1. 复制图片到 ComfyUI input
    input_filename = f"{uuid.uuid4().hex}.png"
    shutil.copy(input_image_path, comfyui_input_dir() / input_filename)
    
    # 2. 加载工作流
    with open(WORKFLOW_DIR / "upscale_4x.json", 'r', encoding='utf-8') as f:
        workflow = json.load(f)
    
    # 3. 更新参数
    workflow["1"]["inputs"]["image"] = input_filename
    
    # 4. 调用
    result = call_comfyui(workflow)
    
    print(f"{'='*60}")
    print(f"✅ 放大完成！")
    print(f"{'='*60}\n")
    
    return result


def qwen_i2i(input_image_path, prompt, width=904, height=1600, steps=4, cfg=1.0):
    """
    Qwen 图生图（本地）
    
    Args:
        input_image_path: 输入图片路径
        prompt: 提示词
        width: 宽度
        height: 高度
        steps: 步数
        cfg: CFG值
    
    Returns:
        输出图片路径
    """
    print(f"\n{'='*60}")
    print(f"🎨 Qwen 图生图")
    print(f"{'='*60}")
    print(f"📷 输入: {input_image_path}")
    print(f"💬 提示词: {prompt}")
    print(f"📐 尺寸: {width}x{height}")
    
    # 1. 复制图片
    input_filename = f"{uuid.uuid4().hex}.png"
    shutil.copy(input_image_path, comfyui_input_dir() / input_filename)
    
    # 2. 加载工作流
    with open(WORKFLOW_DIR / "qwen_i2i.json", 'r', encoding='utf-8') as f:
        workflow = json.load(f)
    
    # 3. 更新参数
    workflow["12"]["inputs"]["image"] = input_filename
    workflow["11"]["inputs"]["prompt"] = prompt
    workflow["20"]["inputs"]["width"] = width
    workflow["20"]["inputs"]["height"] = height
    workflow["9"]["inputs"]["steps"] = steps
    workflow["9"]["inputs"]["cfg"] = cfg
    
    # 4. 调用
    result = call_comfyui(workflow)
    
    print(f"{'='*60}")
    print(f"✅ 图生图完成！")
    print(f"{'='*60}\n")
    
    return result


# ==================== 测试 ====================
if __name__ == "__main__":
    test_dir = Path(__file__).parent / "test"
    test_image = test_dir / "1.png"
    
    if not test_image.exists():
        print(f"❌ 测试图片不存在: {test_image}")
        exit(1)
    
    print(f"\n🧪 测试本地 ComfyUI\n")
    
    # 测试 1: 4x 放大
    try:
        result = upscale_4x(str(test_image))
        print(f"✅ 测试 1 成功: {result}\n")
    except Exception as e:
        print(f"❌ 测试 1 失败: {e}\n")
    
    # 测试 2: Qwen 图生图
    try:
        result = qwen_i2i(
            str(test_image),
            prompt="美女在海边",
            width=904,
            height=1600
        )
        print(f"✅ 测试 2 成功: {result}\n")
    except Exception as e:
        print(f"❌ 测试 2 失败: {e}\n")
