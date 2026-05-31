"""
云端 ComfyUI API 调用
自动扫描 cloud_wf 文件夹中的工作流配置
"""

import requests
import time
import uuid
import json
from pathlib import Path
import urllib.parse
import re
from config_store import get_setting

# ==================== 云端配置 ====================
SERVERS = {
    "main": "https://uu788958-76956e56c524.westd.seetacloud.com:8443",
    "backup": "https://uu999999-xxxxxxxx.westd.seetacloud.com:8443",
}

CLOUD_BASE = SERVERS["main"]
CLOUD_WF_DIR = Path(__file__).parent / "cloud_wf"


def cloud_base():
    return get_setting("cloud_comfyui_base", CLOUD_BASE).rstrip("/")

# ==================== 工作流管理 ====================

def scan_workflows():
    """扫描所有工作流配置（支持子文件夹）"""
    if not CLOUD_WF_DIR.exists():
        CLOUD_WF_DIR.mkdir(parents=True, exist_ok=True)
        print(f"⚠️ 已创建 cloud_wf 文件夹: {CLOUD_WF_DIR}")
        return {}
    
    workflows = {}
    
    # ✅ 扫描子文件夹
    for category_dir in CLOUD_WF_DIR.iterdir():
        if category_dir.is_dir():
            for json_file in category_dir.glob("*.json"):
                try:
                    with open(json_file, 'r', encoding='utf-8') as f:
                        config = json.load(f)
                    
                    # ✅ key 格式：category/filename
                    key = f"{category_dir.name}/{json_file.stem}"
                    
                    workflows[key] = {
                        'file': json_file,
                        'config': config,
                        'category': category_dir.name
                    }
                except Exception as e:
                    print(f"⚠️ 加载失败: {json_file.name} - {e}")
    
    return workflows

# ==================== 工作流信息 ====================

def get_workflow_info(workflow_name):
    """获取工作流的最低参数信息"""
    config = get_workflow_config(workflow_name)
    params_template = config.get('params', {})
    defaults = config.get('defaults', {})
    
    # 提取所有占位符
    placeholders = set()
    for value in params_template.values():
        if isinstance(value, str) and value.startswith('{') and value.endswith('}'):
            placeholders.add(value[1:-1])
    
    # ✅ 定义每种类型工作流的必需参数
    output_type = config.get('output_type', 'videos')
    workflow_id = config.get('workflow_id', '')
    
    # ✅ 根据工作流类型定义必需参数
    if output_type == 'videos':
        key_params = ['uploaded_image', 'prompt', 'frames', 'resolution', 'fps']
    elif 'SeedVR2' in workflow_id or '放大' in workflow_id:
        key_params = ['uploaded_image', 'scale']
    elif '编辑' in workflow_id or 'edit' in workflow_id.lower():
        key_params = ['uploaded_image', 'prompt']
    else:
        # 文生图
        key_params = ['prompt', 'width', 'height']
    
    # 构建最低参数列表
    required_params = []
    for param in key_params:
        if param in placeholders or param in defaults:
            required_params.append({
                "name": param,
                "type": "string" if param in ['uploaded_image', 'prompt'] else "number",
                "default": defaults.get(param)
            })
    
    return {
        "name": workflow_id,
        "description": config.get('description', 'N/A'),
        "output_type": output_type,
        "required_params": required_params
    }


def list_all_workflows_info():
    """
    列出所有工作流的信息（含最低参数）
    
    Returns:
        {
            "image/Z-image": {...},
            "video/WAN2.2": {...}
        }
    """
    workflows = scan_workflows()
    result = {}
    
    for key in workflows:
        try:
            result[key] = get_workflow_info(key)
        except Exception as e:
            print(f"⚠️ 获取工作流信息失败 ({key}): {e}")
    
    return result
def list_workflows():
    """列出所有可用的工作流"""
    workflows = scan_workflows()
    
    if not workflows:
        print("❌ 未找到任何工作流配置文件")
        print(f"   请将工作流 JSON 文件放到: {CLOUD_WF_DIR}")
        return
    
    print(f"\n{'='*60}")
    print(f"📋 可用的云端工作流 (共 {len(workflows)} 个)")
    print(f"{'='*60}")
    
    for i, (name, data) in enumerate(workflows.items(), 1):
        config = data['config']
        file_size = data['file'].stat().st_size / 1024
        
        print(f"{i}. {name}")
        print(f"   ID: {config.get('workflow_id', 'N/A')}")
        print(f"   描述: {config.get('description', 'N/A')}")
        print(f"   输出: {config.get('output_type', 'videos')}")
        print(f"   文件大小: {file_size:.1f} KB")
        print()


def get_workflow_config(workflow_name):
    """
    根据工作流名称获取配置
    支持：完整路径 (image/Z-image) 或 部分匹配 (Z-image)
    """
    workflows = scan_workflows()
    
    # 完全匹配（带分类）
    if workflow_name in workflows:
        return workflows[workflow_name]['config']
    
    # 部分匹配（不区分大小写）
    workflow_name_lower = workflow_name.lower()
    matches = []
    
    for key, data in workflows.items():
        filename = key.split('/')[-1]  # 提取文件名部分
        if workflow_name_lower in filename.lower():
            matches.append((key, data['config']))
    
    if len(matches) == 1:
        return matches[0][1]
    elif len(matches) > 1:
        print(f"\n⚠️ 找到多个匹配的工作流:")
        for i, (name, _) in enumerate(matches, 1):
            print(f"  {i}. {name}")
        raise ValueError(f"请使用完整的工作流名称")
    else:
        raise FileNotFoundError(f"未找到工作流: {workflow_name}")


def merge_params(config, user_params):
    """
    合并配置参数和用户参数
    
    Args:
        config: 工作流配置
        user_params: 用户提供的参数 {"prompt": "xxx", "frames": 5, ...}
    
    Returns:
        完整的 input_values
    """
    # 获取默认值
    defaults = config.get('defaults', {})
    
    # 合并用户参数和默认值
    merged = {**defaults, **user_params}
    
    # 获取参数模板
    params_template = config.get('params', {})
    
    # 替换占位符
    input_values = {}
    
    for key, value in params_template.items():
        if isinstance(value, str) and value.startswith('{') and value.endswith('}'):
            # 占位符，需要替换
            param_name = value[1:-1]  # 去掉 { }
            
            if param_name in merged:
                input_values[key] = merged[param_name]
            else:
                raise ValueError(f"缺少必需参数: {param_name}")
        else:
            # 固定值，直接使用
            input_values[key] = value
    
    return input_values


# ==================== 核心函数 ====================

def upload_image(image_path):
    """上传图片到云端"""
    print(f"📤 上传图片: {Path(image_path).name}")
    
    with open(image_path, 'rb') as f:
        response = requests.post(
            f"{cloud_base()}/api/comfy/upload/image",
            files={'image': f},
            timeout=60
        )
        response.raise_for_status()
    
    result = response.json()
    filename = result.get('name')
    print(f"   ✅ 上传成功: {filename}")
    return filename


def submit_workflow(workflow_id, input_values):
    """提交工作流任务"""
    print(f"🎬 提交工作流: {workflow_id}")
    
    payload = {
        "workflow_id": workflow_id,
        "input_values": input_values
    }
    
    response = requests.post(
        f"{cloud_base()}/api/workflow/generate",
        json=payload,
        timeout=30
    )
    response.raise_for_status()
    
    result = response.json()
    
    if not result.get('success', False):
        raise RuntimeError(f"工作流执行失败: {result.get('error', '未知错误')}")
    
    prompt_id = result.get('prompt_id')
    if not prompt_id:
        raise RuntimeError("未获取到 prompt_id")
    
    print(f"   ✅ 任务 ID: {prompt_id}")
    return prompt_id


def wait_for_result(prompt_id, timeout=600, output_type="videos"):
    """轮询等待任务完成"""
    print(f"⏳ 等待生成...")
    start_time = time.time()
    loop_count = 0
    
    while time.time() - start_time < timeout:
        time.sleep(3)
        loop_count += 1
        
        hist_url = f"{cloud_base()}/api/comfy/proxy/history"
        debug = (loop_count <= 3)
        
        try:
            hist_resp = requests.get(hist_url, timeout=10)
            
            if hist_resp.status_code != 200:
                continue
            
            history = hist_resp.json()
            
            if prompt_id in history:
                task_data = history[prompt_id]
                outputs = task_data.get("outputs", {})
                
                if not outputs:
                    continue
                
                for node_id, node_output in outputs.items():
                    file_data = None
                    file_key = None
                    
                    search_keys = ["gifs", "videos", "images"] if output_type == "videos" else ["images", "gifs", "videos"]
                    
                    for key in search_keys:
                        if key in node_output and node_output[key]:
                            file_data = node_output[key][0]
                            file_key = key
                            break
                    
                    if file_data:
                        filename = file_data.get("filename")
                        subfolder = file_data.get("subfolder", "")
                        
                        if filename:
                            print(f"✅ 生成完成: {filename}")
                            return download_file(filename, subfolder, output_type)
        
        except Exception as e:
            if debug:
                print(f"   ⚠️ 异常: {e}")
        
        elapsed = int(time.time() - start_time)
        if elapsed % 10 == 0 and not debug:
            print(f"   等待中... ({elapsed}秒)")
    
    raise TimeoutError(f"生成超时 ({timeout}秒)")


def download_file(filename, subfolder, output_type="videos"):
    """从云端下载文件"""
    print(f"⬇️ 下载文件...")
    
    filename_enc = urllib.parse.quote(filename)
    subfolder_enc = urllib.parse.quote(subfolder) if subfolder else ""
    
    if subfolder:
        download_url = f"{cloud_base()}/api/comfy/view?filename={filename_enc}&subfolder={subfolder_enc}&type=output"
    else:
        download_url = f"{cloud_base()}/api/comfy/view?filename={filename_enc}&type=output"
    
    response = requests.get(download_url, timeout=120)
    response.raise_for_status()
    
    output_dir = Path(output_type) / "comfyui_output"
    output_dir.mkdir(parents=True, exist_ok=True)
    
    ext = Path(filename).suffix or (".mp4" if output_type == "videos" else ".png")
    local_filename = f"cloud_{uuid.uuid4().hex}{ext}"
    local_path = output_dir / local_filename
    
    with open(local_path, "wb") as f:
        f.write(response.content)
    
    file_size = local_path.stat().st_size / 1024 / 1024
    print(f"   ✅ 已保存: {local_path} ({file_size:.2f} MB)")
    
    return str(local_path)


# ==================== 通用工作流调用 ====================

def run_workflow(workflow_name, **user_params):
    """
    通用工作流调用
    
    Args:
        workflow_name: 工作流名称（完整或部分）
        **user_params: 用户参数，例如 prompt="xxx", frames=5
    
    Returns:
        本地文件路径
    
    Example:
        run_workflow("WAN2.2", 
                     image="test/1.png",
                     prompt="女人跳舞", 
                     frames=6,
                     fps=30)
    """
    print(f"\n{'='*60}")
    print(f"🚀 运行云端工作流")
    print(f"{'='*60}")
    
    # 1. 加载配置
    config = get_workflow_config(workflow_name)
    workflow_id = config.get('workflow_id')
    output_type = config.get('output_type', 'videos')
    timeout = config.get('timeout', 600)
    
    print(f"📋 工作流: {workflow_id}")
    print(f"📝 描述: {config.get('description', 'N/A')}")
    print(f"📤 输出: {output_type}")
    
    # 2. 处理图片上传
    if 'image' in user_params:
        image_path = user_params.pop('image')
        uploaded_filename = upload_image(image_path)
        user_params['uploaded_image'] = uploaded_filename
    
    # 3. 合并参数
    input_values = merge_params(config, user_params)
    
    # 4. 提交任务
    prompt_id = submit_workflow(workflow_id, input_values)
    
    # 5. 等待结果
    result_path = wait_for_result(prompt_id, timeout=timeout, output_type=output_type)
    
    print(f"{'='*60}")
    print(f"✅ 完成！")
    print(f"{'='*60}\n")
    
    return result_path


# ==================== 便捷函数 ====================

def image_to_video(image_path, prompt, frames=3, resolution=1024, fps=30):
    """
    图生视频便捷函数
    
    Args:
        image_path: 输入图片路径
        prompt: 提示词
        frames: 帧数控制（实际帧数 = frames * 16 + 1）
        resolution: 分辨率
        fps: 帧率
    
    Returns:
        视频路径
    """
    return run_workflow(
        "WAN2.2-LightX2V-I2V",  # 工作流名称（部分匹配）
        image=image_path,
        prompt=prompt,
        frames=frames,
        resolution=resolution,
        fps=fps
    )

def text_to_image(prompt, width=720, height=1280, steps=9, cfg=1, seed=None):
    """
    文生图便捷函数（Qwen Image）
    
    Args:
        prompt: 提示词
        width: 宽度（默认 720）
        height: 高度（默认 1280）
        steps: 步数（默认 9）
        cfg: CFG值（默认 1）
        seed: 随机种子（None=随机）
    
    Returns:
        图片路径
    """
    import random
    
    params = {
        "prompt": prompt,
        "width": width,
        "height": height,
        "steps": steps,
        "cfg": cfg,
        "denoise": 1
    }
    
    # 如果没有指定 seed，使用随机值
    if seed is not None:
        params["seed"] = seed
    else:
        params["seed"] = random.randint(100000000000000, 999999999999999)
    
    return run_workflow("Z-image", **params)

def upscale_image(image_path, scale=4):
    """
    图片高清放大
    
    Args:
        image_path: 输入图片路径
        scale: 放大倍数（默认4倍）
    
    Returns:
        图片路径
    """
    return run_workflow(
        "SeedVR2",  # 部分匹配
        image=image_path,
        scale=scale
    )

def edit_image(image_path, prompt):
    """
    图片编辑（Qwen）
    
    Args:
        image_path: 输入图片路径
        prompt: 编辑提示词
    
    Returns:
        图片路径
    """
    return run_workflow(
        "qwen单图编辑",  # 部分匹配
        image=image_path,
        prompt=prompt
    )
# ==================== 测试 ====================

if __name__ == "__main__":
    import sys
    
    if len(sys.argv) > 1:
        command = sys.argv[1]
        
        if command == "list":
            list_workflows()
        
        elif command == "test":
            # 图生视频测试
            test_image = Path("test/1.png")
            if not test_image.exists():
                print(f"❌ 测试图片不存在: {test_image}")
                exit(1)
            
            try:
                result = image_to_video(str(test_image), "女人微笑", frames=3)
                print(f"\n✅ 成功: {result}")
            except Exception as e:
                print(f"\n❌ 失败: {e}")
        
        elif command == "test-t2i":
            # 文生图测试
            try:
                result = text_to_image("一只可爱的橘猫", width=720, height=1280)
                print(f"\n✅ 成功: {result}")
            except Exception as e:
                print(f"\n❌ 失败: {e}")
        
        else:
            print(f"可用命令: list | test | test-t2i")
    
    else:
        list_workflows()



# python cloud_cfui.py test       # 测试图生视频
# python cloud_cfui.py test-t2i   # 测试文生图
