"""
AI动画剧情工程管理器 - Backend API v2.0
✅ Flask REST API
✅ 保留所有原有功能
✅ 实时进度推送 (SSE)
"""

from flask import Flask, request, jsonify, send_file, send_from_directory, Response
from flask_cors import CORS
import json
from PIL import Image
from pathlib import Path
import uuid
from datetime import datetime
from openai import OpenAI
import requests
import io
import traceback
import os
from config_store import get_setting, load_config, masked_config, save_config
from video_api import VideoGenerator
from comfyui_api import upscale_4x, qwen_i2i
from cloud_cfui import (
    image_to_video, 
    text_to_image, 
    upscale_image,      # ✅ 新增
    edit_image,         # ✅ 新增
    list_all_workflows_info
)
# ==================== 配置 ====================
DEEPSEEK_API_KEY = get_setting("deepseek_api_key")
GRSAI_API_KEY = get_setting("grsai_api_key")
GRSAI_HOST = get_setting("grsai_host")
IMAGE_UPLOAD_SERVER = get_setting("image_upload_server")
STATIC_BASE_URL = get_setting("public_base_url")
TIMEOUT = 30000


def refresh_runtime_config():
    global DEEPSEEK_API_KEY, GRSAI_API_KEY, GRSAI_HOST, IMAGE_UPLOAD_SERVER, STATIC_BASE_URL
    config = load_config()
    DEEPSEEK_API_KEY = config.get("deepseek_api_key", "")
    GRSAI_API_KEY = config.get("grsai_api_key", "")
    GRSAI_HOST = config.get("grsai_host", "https://grsai.dakka.com.cn")
    IMAGE_UPLOAD_SERVER = config.get("image_upload_server", "http://43.143.145.118:8085")
    STATIC_BASE_URL = config.get("public_base_url", "http://localhost:5001").rstrip("/")


def public_url(path):
    refresh_runtime_config()
    clean = str(path or "").replace(os.sep, "/").lstrip("/")
    return f"{STATIC_BASE_URL}/{clean}" if STATIC_BASE_URL else f"/{clean}"


def strip_public_base(value):
    refresh_runtime_config()
    text = str(value or "").split("?")[0]
    if STATIC_BASE_URL and text.startswith(f"{STATIC_BASE_URL}/"):
        return text.replace(f"{STATIC_BASE_URL}/", "", 1)
    return text.lstrip("/")

# 生图api
from image_api import (
    ImageGenerator,
    YunwuMJAPI,  # MJ专用API
    upload_image_to_server,
    download_image,
    image_to_base64
)


# ==================== Flask 初始化 ====================
app = Flask(__name__)
CORS(app)  # 允许跨域请求

# ==================== 静态文件配置 ====================
import os
BASE_DIR = os.path.dirname(os.path.abspath(__file__))



# ==================== 原有配置继续 ====================
app.config['IMAGES_FOLDER'] = os.path.abspath('images')
app.config['PROJECTS_FOLDER'] = os.path.abspath('projects')

# CORS 配置
CORS(app, resources={
    r"/*": {
        "origins": "*",
        "methods": ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        "allow_headers": ["Content-Type"],
        "supports_credentials": False
    }
})



# ==================== 图片生成API ====================
# ==================== 通用参考图处理函数 ====================

def process_images_to_urls(local_paths):
    """
    将本地图片路径列表转换为URL列表（上传到中转服务器）
    
    Args:
        local_paths: 本地图片路径列表
    
    Returns:
        urls: URL列表
    """
    urls = []
    
    for i, path in enumerate(local_paths):
        try:
            print(f"   📤 上传图片 {i+1}/{len(local_paths)}: {Path(path).name}")
            url = upload_image_to_server(path)
            urls.append(url)
            print(f"      ✅ URL: {url}")
        except Exception as e:
            print(f"      ⚠️ 上传失败: {e}")
    
    print(f"   ✅ 共上传 {len(urls)}/{len(local_paths)} 张图片")
    return urls


def process_images_to_base64(local_paths):
    """
    将本地图片路径列表转换为base64列表
    
    Args:
        local_paths: 本地图片路径列表
    
    Returns:
        base64_list: base64字符串列表（带data URI格式）
    """
    from image_api import image_to_base64
    
    base64_list = []
    
    for i, path in enumerate(local_paths):
        try:
            print(f"   🔧 转换图片 {i+1}/{len(local_paths)}: {Path(path).name}")
            b64 = image_to_base64(path)
            base64_list.append(b64)
            print(f"      ✅ Base64长度: {len(b64)} 字符")
        except Exception as e:
            print(f"      ⚠️ 转换失败: {e}")
    
    print(f"   ✅ 共转换 {len(base64_list)}/{len(local_paths)} 张图片")
    return base64_list


# ==================== LLM API ====================
class LLMClient:
    """统一的LLM客户端"""
    
    def __init__(self, provider="deepseek"):
        self.provider = provider
        refresh_runtime_config()
        
        if provider == "deepseek":
            self.client = OpenAI(
                api_key=DEEPSEEK_API_KEY,
                base_url="https://api.deepseek.com"
            )
            self.model = "deepseek-chat"
        
        elif provider == "gemini":
            self.client = OpenAI(
                api_key=GRSAI_API_KEY,
                base_url=f"{GRSAI_HOST.rstrip('/')}/v1"
            )
            self.model = "gemini-3-pro"
        
        else:
            raise ValueError(f"不支持的provider: {provider}")
            
    def _remove_thinking(self, text):
        """移除 <think>...</think> 标签及其内容"""
        import re
        cleaned = re.sub(r'<think>.*?</think>', '', text, flags=re.DOTALL)
        cleaned = re.sub(r'\n{3,}', '\n\n', cleaned)
        return cleaned.strip()
    
    def call(self, prompt, system_msg="你是一个专业的AI助手"):
        try:
            response = self.client.chat.completions.create(
                model=self.model,
                messages=[
                    {"role": "system", "content": system_msg},
                    {"role": "user", "content": prompt},
                ],
                stream=False
            )
            
            result = response.choices[0].message.content
            
            if self.provider == "gemini":
                result = self._remove_thinking(result)

            conversation = {
                "timestamp": datetime.now().isoformat(),
                "system": system_msg,
                "user": prompt,
                "assistant": result,
                "model": self.model
            }
            
            return result, conversation
            
        except Exception as e:
            error_msg = f"API调用错误: {str(e)}"
            conversation = {
                "timestamp": datetime.now().isoformat(),
                "system": system_msg,
                "user": prompt,
                "assistant": error_msg,
                "model": self.model,
                "error": True
            }
            return error_msg, conversation


# ==================== 提示词解析器 ====================
def parse_character_scene_prompts(text):
    """解析Step4的人物场景提示词 - 统一结构版本"""
    result = {"characters": {}, "scenes": {}}
    
    lines = text.split("\n")
    current_section = None
    current_item = None
    current_dict = None
    
    for line in lines:
        line = line.strip()
        
        if not line:
            continue
        
        # 判断当前是人物还是场景部分
        if "人物" in line or "Character" in line:
            current_section = "character"
            current_dict = result["characters"]
            continue
        elif "场景" in line or "Scene" in line or "环境" in line:
            current_section = "scene"
            current_dict = result["scenes"]
            continue
        
        # 识别 ID 行（js1: 或 local1:）
        if line.endswith("：") or line.endswith(":"):
            item_id = line.rstrip("：:")
            
            import re
            # ✅ 验证格式：jsX 或 localX
            if current_section == "character" and re.match(r'^js\d+$', item_id, re.IGNORECASE):
                current_item = item_id.lower()
                current_dict[current_item] = {
                    "name": "",
                    "prompt": "",
                    "base_img": "",
                    "view_img": ""
                }
            elif current_section == "scene" and re.match(r'^local\d+$', item_id, re.IGNORECASE):
                current_item = item_id.lower()
                current_dict[current_item] = {
                    "name": "",
                    "prompt": "",
                    "img": ""
                }
            else:
                current_item = None
            continue
        
        # 解析字段
        if current_item and (":" in line or "：" in line):
            # name 字段（通用）
            if "name" in line.lower():
                name = line.split(":", 1)[-1].split("：", 1)[-1].strip().strip('"').strip("'")
                if name:
                    current_dict[current_item]["name"] = name
            
            # prompt 字段（根据类型不同）
            elif current_section == "character" and any(kw in line.lower() for kw in ["people", "prompt", "提示词"]):
                prompt = line.split(":", 1)[-1].split("：", 1)[-1].strip().strip('"').strip("'")
                if prompt:
                    current_dict[current_item]["prompt"] = prompt
            
            elif current_section == "scene" and any(kw in line.lower() for kw in ["local", "prompt", "提示词", "场景"]):
                prompt = line.split(":", 1)[-1].split("：", 1)[-1].strip().strip('"').strip("'")
                if prompt:
                    current_dict[current_item]["prompt"] = prompt
    
    return result

def estimate_grid_count(script, min_grids=2, max_grids=5):
    """
    Auto decide how many storyboard grids (each grid = 9 shots) to produce.
    Heuristic based on text length and paragraph count.
    """
    text = str(script or "").strip()
    if not text:
        return min_grids

    # Rough metrics
    char_len = len(text)
    paras = [p for p in text.split("\n\n") if p.strip()]
    para_count = len(paras)

    # Heuristic: combine length + structure
    score = 0
    if char_len >= 400:
        score += 1
    if char_len >= 900:
        score += 1
    if char_len >= 1500:
        score += 1

    if para_count >= 4:
        score += 1
    if para_count >= 8:
        score += 1

    grids = 2 + score  # start at 2
    if grids < min_grids:
        grids = min_grids
    if grids > max_grids:
        grids = max_grids
    return grids
# ==================== 提示词模板 ====================
class PromptTemplates:
    
    @staticmethod
    def step1_template():
        return """你是一个专业的AI提示词扩写专家和视频内容策略顾问。
你的任务是根据用户提供的简短、核心关键词指令，自动扩写并生成一个完整、详细且专业的**"AI剧情性视频文案生成提示词"**。

[生成提示词模板开始]
你是一个专业的电影编剧、创意总监和科幻故事作家。
我需要你为一部短视频创作一个高度吸引人、充满剧情性和张力的视频文案。

视频核心要求：
主题： [根据用户指令中的主题进行填充和扩写]
时长： [根据用户指令中的时长进行填充]
主角： [根据用户指令中的主角进行填充]
配角： [根据用户指令中的配角进行填充]

剧情要素：
开端： 设定世界背景，引入危机
发展： 展现主角如何面对危机
高潮/抉择： 关键性的抉择
结局： 危机解决或新的篇章

请直接给我这段剧情性的视频文案，只需要一大段，无需任何前言或解释。
[生成提示词模板结束]

我的简短关键词指令是： {theme}"""

    @staticmethod
    def step3_template(script, theme):
        return f"""你是一个专业的视频脚本策划师、分镜设计师。
    请根据以下视频文案生成JSON格式的分镜脚本。

    JSON结构：
    每个分镜包含：
    - segment_id: 分镜ID (数字)
    - time_range: 时间范围
    - edesc: 图片生成提示词(英文,详细描述画面)
    - videodesc: 视频生成提示词  
    - cap: 分镜描述(中文)
    - js: 出现的角色，**必须使用 js1, js2, js3... 格式**，多个角色用逗号分隔(如"js1,js2")，如果没有角色则留空
    - local: 场景名称，**必须使用 local1, local2, local3... 格式

    重要规则：
    1. js字段必须使用 js1, js2, js3 这种格式，不要使用具体人物名字
    2. local字段必须使用 local1, local2, local3 这种格式，不要使用具体场景名字
    3. 如果没有角色出现，js字段留空字符串
    4. 每个分镜必须有场景

    **绝对禁止使用任何代码块标记（如```json、```、markdown等）！
    **必须直接输出原始JSON数组，从 [ 开始，以 ] 结束！
    **不要添加任何解释、前言、后缀！

    视频文案：
    {script}

    主题：
    {theme}"""

    @staticmethod
    def step4_template(base_json):
        return f"""你是一个专业的AI图像提示词专家。
请从以下分镜JSON中提取所有人物和场景，并生成英文生图提示词。

重要规则：
1. **人物统一命名为 js1, js2, js3... 按在分镜中首次出场的顺序编号**
2. **场景统一命名为 local1, local2, local3... 按在分镜中首次出现的顺序编号**
3. **每个人物和场景都必须包含 name 字段（中文名或英文名，从分镜内容中提取）**
4. 提示词要详细描述外貌、服装、气质、环境、光线、氛围等

输出格式（严格按照此格式）：
人物形象提示词：
js1：
name: "人物名字（从分镜中提取）"
people: "英文生图提示词,详细描述外貌、服装、气质"

js2：
name: "人物名字（从分镜中提取）"
people: "英文生图提示词,详细描述外貌、服装、气质"

场景环境提示词：
local1：
name: "场景名称（从分镜中提取）"
local: "英文生图提示词,详细描述场景的环境、光线、氛围、地形、建筑风格等"

local2：
name: "场景名称（从分镜中提取）"
local: "英文生图提示词..."

分镜JSON：
{base_json}"""

    @staticmethod
    def step5_template(base_json, character_scene):
        return f"""你是一位资深电影摄影师。
    请整合分镜和人物场景信息，生成完整的分镜JSON。

    输出格式：
    标准JSON数组，每个分镜包含：
    - segment_id, time_range, edesc(英文), videodesc, cap, js, local

    绝对禁止使用任何代码块标记（如```json、```、markdown等）！
    必须直接输出原始JSON数组，从 [ 开始，以 ] 结束！
    不要添加任何解释、前言、后缀！

    原始分镜：
    {base_json}

    人物场景：
    {character_scene}"""


# ==================== Agent ====================
class StoryAgent:
    def __init__(self, provider="deepseek"):
        self.client = LLMClient(provider)
        self.prompts = PromptTemplates()
    
    def step1_generate_script_prompt(self, theme):
        prompt = self.prompts.step1_template().format(theme=theme)
        return self.client.call(prompt)
    
    def step2_generate_script(self, script_prompt):
        return self.client.call(script_prompt)
    
    def step3_generate_base_storyboard(self, script, theme):
        prompt = self.prompts.step3_template(script, theme)
        result, conversation = self.client.call(prompt)
        
        try:
            cleaned = result.strip()
            
            # ✅ 强力清理 Markdown
            if cleaned.startswith("```"):
                lines = cleaned.split("\n")
                for i, line in enumerate(lines):
                    if line.strip().startswith("["):
                        cleaned = "\n".join(lines[i:])
                        break
            
            if cleaned.endswith("```"):
                lines = cleaned.split("\n")
                for i in range(len(lines) - 1, -1, -1):
                    if lines[i].strip().endswith("]"):
                        cleaned = "\n".join(lines[:i+1])
                        break
            
            cleaned = cleaned.strip()
            
            # 确保以 [ 开头、] 结尾
            if not cleaned.startswith("["):
                idx = cleaned.find("[")
                if idx != -1:
                    cleaned = cleaned[idx:]
            
            if not cleaned.endswith("]"):
                idx = cleaned.rfind("]")
                if idx != -1:
                    cleaned = cleaned[:idx+1]
            
            json_data = json.loads(cleaned)
            return json.dumps(json_data, ensure_ascii=False, indent=2), conversation
        except:
            return result, conversation
    
    def step4_extract_characters_scenes(self, base_json):
        prompt = self.prompts.step4_template(base_json)
        result, conversation = self.client.call(prompt)
        
        parsed = parse_character_scene_prompts(result)
        
        return result, conversation, parsed
    
    def step5_generate_final_storyboard(self, base_json, character_scene):
        prompt = self.prompts.step5_template(base_json, character_scene)
        result, conversation = self.client.call(prompt)
        
        try:
            cleaned = result.strip()
            
            # ✅ 强力清理 Markdown 代码块
            # 移除开头的 ```json 或 ```
            if cleaned.startswith("```"):
                lines = cleaned.split("\n")
                # 找到第一个以 [ 开头的行
                for i, line in enumerate(lines):
                    if line.strip().startswith("["):
                        cleaned = "\n".join(lines[i:])
                        break
            
            # 移除结尾的 ```
            if cleaned.endswith("```"):
                lines = cleaned.split("\n")
                # 从后往前找到最后一个以 ] 结尾的行
                for i in range(len(lines) - 1, -1, -1):
                    if lines[i].strip().endswith("]"):
                        cleaned = "\n".join(lines[:i+1])
                        break
            
            cleaned = cleaned.strip()
            
            # ✅ 确保以 [ 开头、] 结尾
            if not cleaned.startswith("["):
                print(f"⚠️ Step 5 返回内容不以 [ 开头，前100字符: {cleaned[:100]}")
                # 尝试找到第一个 [
                idx = cleaned.find("[")
                if idx != -1:
                    cleaned = cleaned[idx:]
                    print(f"✅ 找到 [ 位置: {idx}，已截取")
                else:
                    print(f"❌ 未找到 [ 符号，无法解析")
                    return result, conversation
            
            if not cleaned.endswith("]"):
                print(f"⚠️ Step 5 返回内容不以 ] 结尾，后100字符: {cleaned[-100:]}")
                # 尝试找到最后一个 ]
                idx = cleaned.rfind("]")
                if idx != -1:
                    cleaned = cleaned[:idx+1]
                    print(f"✅ 找到 ] 位置: {idx}，已截取")
                else:
                    print(f"❌ 未找到 ] 符号，无法解析")
                    return result, conversation
            
            print(f"📝 Step 5 清理后的内容前100字符: {cleaned[:100]}")
            print(f"📝 Step 5 清理后的内容后100字符: {cleaned[-100:]}")
            
            # ✅ 尝试解析
            json_data = json.loads(cleaned)
            
            # ✅ 验证是否是数组
            if not isinstance(json_data, list):
                print(f"⚠️ Step 5 返回的不是数组: {type(json_data)}")
                return result, conversation
            
            print(f"✅ Step 5 成功解析为数组，共 {len(json_data)} 个分镜")
            return json_data, conversation
            
        except json.JSONDecodeError as e:
            print(f"❌ Step 5 JSON 解析失败: {e}")
            print(f"   原始返回: {result}")
            return result, conversation
        except Exception as e:
            print(f"❌ Step 5 处理失败: {e}")
            traceback.print_exc()
            return result, conversation


# ==================== 工程管理器 ====================
class ProjectManager:
    def __init__(self, projects_dir="projects"):
        self.projects_dir = Path(projects_dir)
        self.projects_dir.mkdir(exist_ok=True)
    
    def create(self, theme):
        project_id = datetime.now().strftime("%Y%m%d_%H%M%S")
        
        data = {
            "id": project_id,
            "theme": theme,
            "created_at": datetime.now().isoformat(),
            
            "script": "",
            "base_json": [],
            
            "characters": {},
            "scenes": {},
            "segments": [],
            
            "conversations": [],
            

        }
        
        self._save(data)
        return data
    
    def load(self, project_id):
        filepath = self.projects_dir / f"{project_id}.json"
        with open(filepath, 'r', encoding='utf-8') as f:
            data = json.load(f)

            return data
    
    def save(self, data):
        self._save(data)
    
    def _save(self, data):
        filepath = self.projects_dir / f"{data['id']}.json"
        with open(filepath, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    
    def list_projects(self):
        projects = []
        for file in self.projects_dir.glob("*.json"):
            with open(file, 'r', encoding='utf-8') as f:
                data = json.load(f)
                projects.append({
                    "id": data["id"],
                    "theme": data.get("theme", "未命名"),
                    "created_at": data.get("created_at", "")
                })
        return sorted(projects, key=lambda x: x["created_at"], reverse=True)
    
    def add_conversation(self, data, conversation):
        if "conversations" not in data:
            data["conversations"] = []
        data["conversations"].append(conversation)
        self._save(data)
        return data
    
    def update_script(self, data, script):
        data["script"] = script
        self._save(data)
        return data
    
    def update_segments(self, data, segments):
        data["segments"] = segments
        self._save(data)
        return data
    
    def update_characters_batch(self, data, characters_dict):
        for char_id, char_data in characters_dict.items():
            if char_id not in data["characters"]:
                data["characters"][char_id] = {}
            data["characters"][char_id].update(char_data)
        self._save(data)
        return data
    
    def update_scenes_batch(self, data, scenes_dict):
        for scene_id, scene_data in scenes_dict.items():
            if scene_id not in data["scenes"]:
                data["scenes"][scene_id] = {}
            data["scenes"][scene_id].update(scene_data)
        self._save(data)
        return data
    
    def update_character(self, data, char_id, updates):
        if char_id not in data["characters"]:
            data["characters"][char_id] = {}
        data["characters"][char_id].update(updates)
        self._save(data)
        return data
    
    def update_scene(self, data, scene_id, updates):
        if scene_id not in data["scenes"]:
            data["scenes"][scene_id] = {}
        data["scenes"][scene_id].update(updates)
        self._save(data)
        return data
    
    def update_segment_image(self, data, segment_id, img_path):
        for seg in data["segments"]:
            if seg["segment_id"] == segment_id:
                seg["img"] = img_path
                break
        self._save(data)
        return data
    
 # ==================== 工作流生成器 ====================
class WorkflowGenerator:
    """将工程JSON转换为工作流JSON"""
    
    @staticmethod
    def from_project(project):
        """
        输入: project dict (包含 characters, scenes, segments)
        输出: { nodes: {}, connections: [] }
        """
        nodes = {}
        connections = []
        counter = 0
        
        # 布局参数
        START_X = 4000
        START_Y = 4000
        COL_GAP = 350
        ROW_GAP = 350
        
        # 记录每个角色/场景的节点ID (用于后续连接)
        char_base = {}   # 人物基础图节点
        char_view = {}   # 人物多角度图节点
        scene_img = {}   # 场景图节点
        
        current_y = START_Y
        
        # ==================== 第一阶段: 人物基础图 ====================
        print(f"📝 生成人物基础图节点...")
        for char_id in sorted(project.get('characters', {}).keys()):
            char = project['characters'][char_id]
            
            # 创建3个节点: text -> size -> image
            text_id = f'wf-node-{counter + 1}'
            size_id = f'wf-node-{counter + 2}'
            img_id = f'wf-node-{counter + 3}'
            counter += 3
            
            nodes[text_id] = {
                'id': text_id,
                'type': 'text',
                'x': START_X,
                'y': current_y,
                'data': {'value': char.get('prompt', '')},
                'config': {}
            }
            
            nodes[size_id] = {
                'id': size_id,
                'type': 'size',
                'x': START_X,
                'y': current_y + 100,
                'data': {'value': '1024x1024'},
                'config': {}
            }
            
            nodes[img_id] = {
                'id': img_id,
                'type': 'image',
                'x': START_X + COL_GAP,
                'y': current_y,
                'data': {'image': public_url(char.get('base_img')) if char.get('base_img') else None},
                'config': {'model': 'sora-image', 'imageSize': '2K'}
            }
            
            # 连接
            connections.append({
                'from': {'node': text_id, 'port': 'text'},
                'to': {'node': img_id, 'port': 'text'}
            })
            connections.append({
                'from': {'node': size_id, 'port': 'size'},
                'to': {'node': img_id, 'port': 'size'}
            })
            
            char_base[char_id] = img_id
            current_y += ROW_GAP
        
        # ==================== 第二阶段: 人物多角度图 ====================
        print(f"📝 生成人物多角度图节点...")
        current_y = START_Y
        for char_id in sorted(project.get('characters', {}).keys()):
            char = project['characters'][char_id]
            
            # 创建2个节点: text -> image (复用之前的size)
            text_id = f'wf-node-{counter + 1}'
            img_id = f'wf-node-{counter + 2}'
            counter += 2
            
            # 找到对应的size节点 (基础图的size)
            base_img_id = char_base[char_id]
            size_conn = next((c for c in connections if c['to']['node'] == base_img_id and c['to']['port'] == 'size'), None)
            size_id = size_conn['from']['node'] if size_conn else None
            
            nodes[text_id] = {
                'id': text_id,
                'type': 'text',
                'x': START_X + COL_GAP,
                'y': current_y + 150,
                'data': {'value': '人物多角度图三视图，正面，侧面，背面，白底'},
                'config': {}
            }
            
            nodes[img_id] = {
                'id': img_id,
                'type': 'image',
                'x': START_X + COL_GAP * 2,
                'y': current_y,
                'data': {'image': public_url(char.get('view_img')) if char.get('view_img') else None},
                'config': {'model': 'sora-image', 'imageSize': '2K'}
            }
            
            # 连接
            connections.append({
                'from': {'node': text_id, 'port': 'text'},
                'to': {'node': img_id, 'port': 'text'}
            })
            if size_id:
                connections.append({
                    'from': {'node': size_id, 'port': 'size'},
                    'to': {'node': img_id, 'port': 'size'}
                })
            # 连接基础图作为参考
            connections.append({
                'from': {'node': char_base[char_id], 'port': 'image'},
                'to': {'node': img_id, 'port': 'reference'}
            })
            
            char_view[char_id] = img_id
            current_y += ROW_GAP
        
        # ==================== 第三阶段: 场景图 ====================
        print(f"📝 生成场景图节点...")
        current_y += 100  # 留点间隔
        for scene_id in sorted(project.get('scenes', {}).keys()):
            scene = project['scenes'][scene_id]
            
            text_id = f'wf-node-{counter + 1}'
            size_id = f'wf-node-{counter + 2}'
            img_id = f'wf-node-{counter + 3}'
            counter += 3
            
            nodes[text_id] = {
                'id': text_id,
                'type': 'text',
                'x': START_X,
                'y': current_y,
                'data': {'value': scene.get('prompt', '')},
                'config': {}
            }
            
            nodes[size_id] = {
                'id': size_id,
                'type': 'size',
                'x': START_X,
                'y': current_y + 100,
                'data': {'value': '1280x720'},
                'config': {}
            }
            
            nodes[img_id] = {
                'id': img_id,
                'type': 'image',
                'x': START_X + COL_GAP,
                'y': current_y,
                'data': {'image': public_url(scene.get('img')) if scene.get('img') else None},
                'config': {'model': 'sora-image', 'imageSize': '2K'}
            }
            
            connections.append({
                'from': {'node': text_id, 'port': 'text'},
                'to': {'node': img_id, 'port': 'text'}
            })
            connections.append({
                'from': {'node': size_id, 'port': 'size'},
                'to': {'node': img_id, 'port': 'size'}
            })
            
            scene_img[scene_id] = img_id
            current_y += ROW_GAP
        
        # ==================== 第四阶段: 分镜图 ====================
        print(f"📝 生成分镜图节点...")
        current_y += 100
        for seg in project.get('segments', []):
            text_id = f'wf-node-{counter + 1}'
            size_id = f'wf-node-{counter + 2}'
            img_id = f'wf-node-{counter + 3}'
            counter += 3
            
            nodes[text_id] = {
                'id': text_id,
                'type': 'text',
                'x': START_X,
                'y': current_y,
                'data': {'value': seg.get('edesc', seg.get('cap', ''))},
                'config': {}
            }
            
            nodes[size_id] = {
                'id': size_id,
                'type': 'size',
                'x': START_X,
                'y': current_y + 100,
                'data': {'value': '1280x720'},
                'config': {}
            }
            
            nodes[img_id] = {
                'id': img_id,
                'type': 'image',
                'x': START_X + COL_GAP,
                'y': current_y,
                'data': {'image': public_url(seg.get('img')) if seg.get('img') else None},
                'config': {'model': 'nano-banana-pro', 'imageSize': '2K'}  # ✅ 改为 Pro
            }
            
            connections.append({
                'from': {'node': text_id, 'port': 'text'},
                'to': {'node': img_id, 'port': 'text'}
            })
            connections.append({
                'from': {'node': size_id, 'port': 'size'},
                'to': {'node': img_id, 'port': 'size'}
            })
            
            # ✅ 连接人物多角度图
            if seg.get('js'):
                for char_id in seg['js'].split(','):
                    char_id = char_id.strip()
                    if char_id in char_view:
                        connections.append({
                            'from': {'node': char_view[char_id], 'port': 'image'},
                            'to': {'node': img_id, 'port': 'reference'}
                        })
                        print(f"   ✅ 分镜 {seg.get('segment_id')} 连接人物 {char_id}")
            
            # ✅✅ 新增：连接场景图
            if seg.get('local'):
                scene_id = seg['local'].strip()
                if scene_id in scene_img:
                    connections.append({
                        'from': {'node': scene_img[scene_id], 'port': 'image'},
                        'to': {'node': img_id, 'port': 'reference'}
                    })
                    print(f"   ✅ 分镜 {seg.get('segment_id')} 连接场景 {scene_id}")
            
            current_y += ROW_GAP
        
        print(f"✅ 工作流生成完成: {len(nodes)} 个节点, {len(connections)} 条连接")
        
        return {
            'nodes': nodes,
            'connections': connections
        } 
    


# ==================== 全局实例 ====================
pm = ProjectManager()
agent = StoryAgent(provider=get_setting("default_llm_provider", "deepseek"))



@app.route('/api/health', methods=['GET'])
def health_check():
    """健康检查"""
    return jsonify({"status": "ok", "message": "Backend is running"})


@app.route('/api/projects', methods=['GET'])
def get_projects():
    """获取所有工程列表"""
    try:
        projects = pm.list_projects()
        return jsonify({"success": True, "data": projects})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/project', methods=['POST'])
def create_project():
    """创建新工程"""
    try:
        data = request.json
        theme = data.get('theme', '')
        
        if not theme:
            return jsonify({"success": False, "error": "主题不能为空"}), 400
        
        project = pm.create(theme)
        return jsonify({"success": True, "data": project})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/project/<project_id>', methods=['GET'])
def get_project(project_id):
    """获取工程详情"""
    try:
        project = pm.load(project_id)
        return jsonify({"success": True, "data": project})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 404


@app.route('/api/project/<project_id>', methods=['PUT'])
def update_project(project_id):
    """更新工程"""
    try:
        project = pm.load(project_id)
        updates = request.json
        
        # 更新字段
        for key, value in updates.items():
            if key in project and key != 'id':
                project[key] = value
        
        pm.save(project)
        return jsonify({"success": True, "data": project})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/generate/script', methods=['POST'])
def generate_script():
    """生成剧本 (5步合一) - 修复版"""
    
    try:
        data = request.get_json()
        project_id = data.get('project_id')
        
        if not project_id:
            return jsonify({"success": False, "error": "Missing project_id"}), 400
        
        proj = pm.load(project_id)
        
    except Exception as e:
        return jsonify({"success": False, "error": f"加载工程失败: {str(e)}"}), 400
    
    def generate():
        try:
            # Step 1
            print("📝 Step 1: 生成文案提示词...")
            yield f"data: {json.dumps({'step': 1, 'message': '生成文案提示词...'}, ensure_ascii=False)}\n\n"
            step1, conv1 = agent.step1_generate_script_prompt(proj['theme'])
            proj_updated = pm.add_conversation(proj, conv1)
            print("✅ Step 1 完成")
            
            # Step 2
            print("📝 Step 2: 生成文案...")
            yield f"data: {json.dumps({'step': 2, 'message': '生成文案...'}, ensure_ascii=False)}\n\n"
            step2, conv2 = agent.step2_generate_script(step1)
            proj_updated = pm.update_script(proj_updated, step2)
            proj_updated = pm.add_conversation(proj_updated, conv2)
            print("✅ Step 2 完成")
            
            # Step 3
            print("📝 Step 3: 生成基础分镜...")
            yield f"data: {json.dumps({'step': 3, 'message': '生成基础分镜...'}, ensure_ascii=False)}\n\n"
            step3, conv3 = agent.step3_generate_base_storyboard(step2, proj_updated['theme'])
            proj_updated = pm.add_conversation(proj_updated, conv3)
            print("✅ Step 3 完成")
            
            # Step 4
            print("📝 Step 4: 提取人物场景...")
            yield f"data: {json.dumps({'step': 4, 'message': '提取人物场景...'}, ensure_ascii=False)}\n\n"
            step4, conv4, parsed = agent.step4_extract_characters_scenes(step3)
            proj_updated = pm.add_conversation(proj_updated, conv4)
            
            if parsed["characters"]:
                proj_updated = pm.update_characters_batch(proj_updated, parsed["characters"])
            if parsed["scenes"]:
                proj_updated = pm.update_scenes_batch(proj_updated, parsed["scenes"])
            print("✅ Step 4 完成")
            
            # Step 5
            print("📝 Step 5: 生成完整分镜...")
            yield f"data: {json.dumps({'step': 5, 'message': '生成完整分镜...'}, ensure_ascii=False)}\n\n"
            step5, conv5 = agent.step5_generate_final_storyboard(step3, step4)
            proj_updated = pm.add_conversation(proj_updated, conv5)

            # ✅ 修复：详细处理返回结果
            if isinstance(step5, list):
                print(f"✅ Step 5 成功解析为 JSON 数组，共 {len(step5)} 个分镜")
                proj_updated = pm.update_segments(proj_updated, step5)
            else:
                print(f"⚠️ Step 5 返回的不是数组，尝试手动解析...")
                print(f"   原始返回: {step5[:200]}...")  # 打印前200字符
                
                # 尝试手动解析
                try:
                    import re
                    cleaned = str(step5).strip()
                    
                    # 移除 Markdown 代码块
                    if cleaned.startswith("```"):
                        lines = cleaned.split("\n")
                        cleaned = "\n".join(lines[1:-1]) if len(lines) > 2 else cleaned
                    
                    # 尝试解析
                    segments = json.loads(cleaned)
                    
                    if isinstance(segments, list):
                        print(f"✅ 手动解析成功，共 {len(segments)} 个分镜")
                        proj_updated = pm.update_segments(proj_updated, segments)
                    else:
                        print(f"❌ 解析结果不是数组: {type(segments)}")
                except Exception as parse_error:
                    print(f"❌ 手动解析失败: {parse_error}")
                    # ✅ 最后的保险：使用 Step 3 的基础分镜
                    try:
                        base_segments = json.loads(step3)
                        if isinstance(base_segments, list):
                            print(f"⚠️ 使用 Step 3 的基础分镜作为备用，共 {len(base_segments)} 个")
                            proj_updated = pm.update_segments(proj_updated, base_segments)
                    except:
                        print("❌ 连基础分镜都无法解析")

            print("✅ Step 5 完成")
            
            # ✅ 完成 - 注意这里！
            print("📝 Step 6: 准备返回最终数据...")
            
            # ✅ 不要直接返回整个 project 对象！太大了！
            # 只返回成功标志
            # ✅ 完成 - 只返回 project_id，避免 JSON 过大被截断
            print("📝 Step 6: 准备返回最终数据...")
            final_message = {
                'step': 6, 
                'message': '完成!',
                'project_id': proj_updated['id']
            }
            print(f"✅ 完成！返回: {final_message}")
            yield f"data: {json.dumps(final_message, ensure_ascii=False)}\n\n"
            
            print(f"✅ 完成！返回数据: {final_message}")
            yield f"data: {json.dumps(final_message, ensure_ascii=False)}\n\n"
            
        except Exception as e:
            print(f"❌ 生成剧本错误: {e}")
            traceback.print_exc()
            error_msg = {'error': str(e)}
            yield f"data: {json.dumps(error_msg, ensure_ascii=False)}\n\n"
    
    return Response(
        generate(),
        mimetype='text/event-stream',
        headers={
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no'
        }
    )


# ==================== 在 generate_image 函数开头添加详细验证 ====================
# ==================== 修复：generate_image 函数 ====================
@app.route('/api/generate/image', methods=['POST'])
def generate_image():
    """
    通用图像生成API
    支持：
    - 标准模型：文生图 / 图生图
    - Midjourney：自动转发到专用路由
    
    ✅ 同时支持 JSON 和 FormData 格式
    """
    try:
        # ==================== 智能解析参数 ====================
        is_json = request.is_json
        
        if is_json:
            data = request.json
            prompt = data.get('prompt')
            model = data.get('model', 'sora-image')
            size = data.get('size', '1:1')
            save_path = data.get('save_path')
            image_size = data.get('image_size', '2K')
            reference_urls = data.get('reference_urls')
            reference_files = []
            
            action = data.get('action')
            task_id = data.get('task_id')
            button_index = data.get('button_index', 1)
            custom_id = data.get('custom_id')
            
            print(f"\n{'='*60}")
            print(f"📥 [图像生成] 收到请求 (JSON格式)")
            print(f"{'='*60}")
        else:
            prompt = request.form.get('prompt')
            model = request.form.get('model', 'sora-image')
            size = request.form.get('size', '1:1')
            save_path = request.form.get('save_path')
            image_size = request.form.get('image_size', '2K')
            
            action = request.form.get('action')
            task_id = request.form.get('task_id')
            button_index = int(request.form.get('button_index', 1))
            custom_id = request.form.get('custom_id')
            
            reference_urls_str = request.form.get('reference_urls')
            reference_urls = None
            if reference_urls_str:
                try:
                    reference_urls = json.loads(reference_urls_str)
                except:
                    print(f"   ⚠️ 解析参考图URL失败")
            
            reference_files = request.files.getlist('reference_images')
            
            print(f"\n{'='*60}")
            print(f"📥 [图像生成] 收到请求 (FormData格式)")
            print(f"{'='*60}")
        
        print(f"   模型: {model}")
        
        # ==================== 🎯 MJ 模型检测与转发 ====================
        if model in ['midjourney', 'niji']:
            print(f"   🎨 检测到 MJ 模型，转发到专用处理...")
            
            # 构建转发数据
            forward_data = {
                'prompt': prompt,
                'model': model,
                'save_path': save_path,
                'action': action,
                'task_id': task_id,
                'button_index': button_index,
                'custom_id': custom_id,
                'reference_urls': reference_urls
            }
            
            # 转发到内部处理函数
            return handle_mj_generation(forward_data, reference_files if not is_json else [])
        
        # ==================== 以下是原有的标准模型逻辑，完全不变 ====================
        
        print(f"   尺寸: {size}")
        print(f"   保存路径: {save_path}")
        print(f"   提示词长度: {len(prompt) if prompt else 0}")
        
        if not is_json:
            print(f"   📎 上传的参考图文件: {len(reference_files)} 张")
        if reference_urls:
            print(f"   🔗 参考图URL: {len(reference_urls)} 张")
        
        # 参数验证
        if not prompt or not prompt.strip():
            print(f"❌ 提示词为空")
            return jsonify({"success": False, "error": "提示词不能为空"}), 400
        
        if not save_path:
            print(f"❌ 保存路径为空")
            return jsonify({"success": False, "error": "保存路径不能为空"}), 400
        
        # 处理参考图
        reference_local_paths = []
        temp_files = []

        if not is_json and reference_files:
            print(f"\n📎 开始处理上传的参考图...")
            
            for i, file in enumerate(reference_files):
                if file and file.filename:
                    print(f"   [{i+1}/{len(reference_files)}] 保存: {file.filename}")
                    
                    temp_dir = Path("temp_uploads")
                    temp_dir.mkdir(exist_ok=True)
                    
                    temp_path = temp_dir / f"{uuid.uuid4().hex}_{file.filename}"
                    file.save(temp_path)
                    temp_files.append(temp_path)
                    reference_local_paths.append(str(temp_path))
                    
                    print(f"      → {temp_path}")
        
        # 调用图像生成
        print(f"\n🎨 开始生成...")
        img_gen = ImageGenerator()

        kwargs = {
            "prompt": prompt,
            "model": model,
            "size": size,
            "save_path": save_path
        }
        
        # 标准模型上传到中转服务器
        if reference_local_paths:
            print(f"   → 标准模型：上传到中转服务器...")
            urls = process_images_to_urls(reference_local_paths)
            if urls:
                kwargs["reference_urls"] = urls
        elif reference_urls:
            print(f"   → 使用参考图URL: {len(reference_urls)} 张")
            kwargs["reference_urls"] = reference_urls

        # 香蕉模型才传 image_size
        if 'banana' in model.lower():
            # 检查是否为 Pro 版本
            is_pro = 'pro' in model.lower()
            if is_pro:
                kwargs["image_size"] = image_size
                print(f"   ✅ Pro 版本，传入分辨率: {image_size}")
            else:
                print(f"   ⚠️ 标准版，不支持分辨率参数")
        
        # 调用生成
        result = img_gen.generate(**kwargs)
        
        # 清理临时文件
        for temp_file in temp_files:
            try:
                if temp_file.exists():
                    temp_file.unlink()
                    print(f"   🗑️ 删除临时文件: {temp_file.name}")
            except Exception as e:
                print(f"   ⚠️ 清理失败: {e}")
        
        # 返回结果
        print(f"\n{'='*60}")
        print(f"✅ 生成成功")
        print(f"{'='*60}")
        print(f"   保存路径: {result}")
        print(f"{'='*60}\n")
        
        return jsonify({
            "success": True,
            "image_path": result
        })
        
    except Exception as e:
        print(f"\n{'='*60}")
        print(f"❌ 生成失败")
        print(f"{'='*60}")
        print(f"   错误: {e}")
        traceback.print_exc()
        print(f"{'='*60}\n")
        
        # 清理临时文件
        for temp_file in temp_files:
            try:
                if temp_file.exists():
                    temp_file.unlink()
            except:
                pass
        
        return jsonify({"success": False, "error": str(e)}), 500

def handle_mj_generation(data, uploaded_files=None):
    """
    MJ 模型统一处理函数
    
    Args:
        data: 请求数据字典
        uploaded_files: 上传的文件列表（FormData 模式）
    
    Returns:
        Flask Response
    """
    try:
        # 提取参数
        prompt = data.get('prompt')
        model = data.get('model', 'midjourney')
        save_path = data.get('save_path')
        action = data.get('action')  # None = imagine
        task_id = data.get('task_id')
        button_index = data.get('button_index', 1)
        custom_id = data.get('custom_id')
        reference_urls = data.get('reference_urls')
        
        print(f"\n🎨 [MJ 处理] 开始")
        print(f"   模型: {model}")
        print(f"   操作: {action or 'imagine'}")
        
        # 参数验证
        if not save_path:
            return jsonify({"success": False, "error": "缺少 save_path"}), 400
        
        # 处理参考图
        reference_images = []
        temp_files = []
        
        # 1. 处理上传的文件（FormData）
        if uploaded_files:
            temp_dir = Path("temp_uploads")
            temp_dir.mkdir(exist_ok=True)
            
            for file in uploaded_files:
                if file and file.filename:
                    temp_path = temp_dir / f"{uuid.uuid4().hex}_{file.filename}"
                    file.save(temp_path)
                    temp_files.append(temp_path)
                    reference_images.append(str(temp_path))
        
        # 2. 处理 URL（下载到本地）
        if reference_urls:
            print(f"   📎 下载参考图: {len(reference_urls)} 张")
            for url in reference_urls:
                try:
                    local_path = download_image(url)
                    reference_images.append(local_path)
                except Exception as e:
                    print(f"   ⚠️ 下载失败: {e}")
        
        # 初始化 MJ API
        mj_api = YunwuMJAPI()
        
        # 构建请求参数
        kwargs = {
            "model": model,
            "save_path": save_path
        }
        
        # 根据操作类型添加参数
        if action == 'blend':
            # Blend 操作
            if len(reference_images) < 2:
                return jsonify({"success": False, "error": "Blend 需要至少 2 张参考图"}), 400
            
            kwargs["action"] = "blend"
            kwargs["reference_images"] = reference_images
            print(f"   → Blend: {len(reference_images)} 张图片")
        
        elif action == 'describe':
            # Describe 操作
            if len(reference_images) == 0:
                return jsonify({"success": False, "error": "Describe 需要 1 张参考图"}), 400
            
            kwargs["action"] = "describe"
            kwargs["reference_images"] = reference_images
            print(f"   → Describe: {reference_images[0]}")
        
        elif action == 'upsample':
            # Upsample 操作
            if not task_id:
                return jsonify({"success": False, "error": "Upsample 需要 task_id"}), 400
            
            kwargs["action"] = "upsample"
            kwargs["task_id"] = task_id
            
            if custom_id:
                kwargs["custom_id"] = custom_id
                print(f"   → Upsample: {task_id} (custom_id: {custom_id[:30]}...)")
            else:
                kwargs["button_index"] = button_index
                print(f"   → Upsample: {task_id} (按钮: U{button_index})")
        
        elif action == 'variation':
            # Variation 操作
            if not task_id:
                return jsonify({"success": False, "error": "Variation 需要 task_id"}), 400
            
            kwargs["action"] = "variation"
            kwargs["task_id"] = task_id
            
            if custom_id:
                kwargs["custom_id"] = custom_id
                print(f"   → Variation: {task_id} (custom_id: {custom_id[:30]}...)")
            else:
                kwargs["button_index"] = button_index
                print(f"   → Variation: {task_id} (按钮: V{button_index})")
        
        elif action == 'reroll':
            # Reroll 操作
            if not task_id:
                return jsonify({"success": False, "error": "Reroll 需要 task_id"}), 400
            
            kwargs["action"] = "reroll"
            kwargs["task_id"] = task_id
            print(f"   → Reroll: {task_id}")
        
        else:
            # Imagine 操作（默认）
            if not prompt:
                return jsonify({"success": False, "error": "Imagine 需要提示词"}), 400
            
            kwargs["prompt"] = prompt
            if reference_images:
                kwargs["reference_images"] = reference_images
            print(f"   → Imagine: {prompt[:60]}...")
            if reference_images:
                print(f"   → 参考图: {len(reference_images)} 张")
        
        # 调用 MJ API
        print(f"📤 调用 YunwuMJAPI...")
        result = mj_api.generate(**kwargs)
        
        # 清理临时文件
        for temp_file in temp_files:
            try:
                if Path(temp_file).exists():
                    Path(temp_file).unlink()
            except:
                pass
        
        # 返回结果
        print(f"✅ [MJ 处理] 完成")
        print(f"   图片: {result.get('image_path')}")
        if result.get('task_id'):
            print(f"   任务ID: {result.get('task_id')}")
        if result.get('buttons'):
            print(f"   按钮数: {len(result.get('buttons'))}")
        print(f"{'='*60}\n")
        
        return jsonify({
            "success": True,
            "image_path": result.get('image_path'),
            "image_url": result.get('image_url'),
            "task_id": result.get('task_id'),
            "buttons": result.get('buttons', []),
            "description": result.get('description')
        })
        
    except Exception as e:
        print(f"❌ [MJ 处理] 失败: {e}")
        traceback.print_exc()
        
        # 清理临时文件
        for temp_file in temp_files:
            try:
                if Path(temp_file).exists():
                    Path(temp_file).unlink()
            except:
                pass
        
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/upload/image', methods=['POST'])
def upload_image():
    try:
        if 'image' not in request.files:  # ✅ 改为 'image'
            return jsonify({"success": False, "error": "未找到图片"}), 400
        
        file = request.files['image']  # ✅ 改为 'image'
        if file.filename == '':
            return jsonify({"success": False, "error": "文件名为空"}), 400
        
        allowed_extensions = {'png', 'jpg', 'jpeg', 'webp', 'gif'}
        ext = file.filename.rsplit('.', 1)[-1].lower()
        if ext not in allowed_extensions:
            return jsonify({"success": False, "error": "不支持的文件格式"}), 400
        
        filename = f"{uuid.uuid4().hex}.{ext}"
        upload_dir = Path("images/uploads")
        upload_dir.mkdir(parents=True, exist_ok=True)
        
        filepath = upload_dir / filename
        file.save(str(filepath))
        
        file_url = public_url(str(filepath).replace(os.sep, '/'))
        
        print(f"✅ 图片已上传: {filepath}")
        
        return jsonify({
            "success": True,
            "path": str(filepath).replace(os.sep, '/'),
            "url": file_url  # ✅ 返回完整 URL
        })
        
    except Exception as e:
        print(f"❌ 上传失败: {e}")
        return jsonify({"success": False, "error": str(e)}), 500




@app.route('/api/upload/reference', methods=['POST'])
def upload_reference():
    """上传单张或多张参考图到中转服务器"""
    try:
        data = request.json
        
        # 支持单张或多张
        if 'image_path' in data:
            # 单张图片
            image_path = data.get('image_path')
            if not image_path:
                return jsonify({"success": False, "error": "缺少图片路径"}), 400
            
            print(f"📤 上传参考图: {image_path}")
            url = upload_image_to_server(image_path)
            print(f"✅ 上传成功: {url}")
            
            return jsonify({
                "success": True,
                "url": url
            })
        
        elif 'image_paths' in data:
            # 多张图片
            image_paths = data.get('image_paths', [])
            if not image_paths:
                return jsonify({"success": False, "error": "缺少图片路径"}), 400
            
            print(f"📤 批量上传 {len(image_paths)} 张参考图...")
            urls = process_images_to_urls(image_paths)
            
            return jsonify({
                "success": True,
                "urls": urls
            })
        
        else:
            return jsonify({"success": False, "error": "缺少 image_path 或 image_paths"}), 400
        
    except Exception as e:
        print(f"❌ 上传失败: {e}")
        return jsonify({"success": False, "error": str(e)}), 500
    

@app.route('/api/settings', methods=['GET'])
def get_settings():
    """Return editable runtime settings with secret values masked."""
    try:
        return jsonify({"success": True, "settings": masked_config()})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/settings', methods=['POST', 'PUT'])
def update_settings():
    """Update runtime settings used by local and deployed instances."""
    try:
        data = request.json or {}
        settings = data.get("settings", data)
        saved = save_config(settings)
        refresh_runtime_config()

        global agent
        provider = saved.get("default_llm_provider", "deepseek")
        agent = StoryAgent(provider=provider)

        return jsonify({
            "success": True,
            "settings": masked_config(),
            "provider": provider,
            "model": agent.client.model
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/settings/llm', methods=['POST'])
def update_llm_provider():
    """切换 LLM 提供商"""
    try:
        data = request.json
        provider = data.get('provider', 'deepseek')
        save_config({"default_llm_provider": provider})
        refresh_runtime_config()
        
        global agent
        agent = StoryAgent(provider=provider)
        
        return jsonify({
            "success": True,
            "provider": provider,
            "model": agent.client.model
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

# ==================== 静态文件服务 ====================

@app.route('/projects/<path:filename>', methods=['GET'])
def serve_project_file(filename):
    """提供工程文件服务"""
    try:
        projects_dir = app.config['PROJECTS_FOLDER']
        file_path = os.path.join(projects_dir, filename)
        
        if not os.path.abspath(file_path).startswith(projects_dir):
            return jsonify({"error": "Invalid path"}), 403
        
        if not os.path.exists(file_path):
            return jsonify({"error": "File not found"}), 404
        
        return send_from_directory(projects_dir, filename)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route('/images/<path:filename>', methods=['GET'])
def serve_images(filename):  # 👈 改名为 serve_images 避免冲突
    """提供图片文件服务"""
    try:
        images_dir = app.config['IMAGES_FOLDER']
        file_path = os.path.join(images_dir, filename)
        
        if not os.path.abspath(file_path).startswith(images_dir):
            return jsonify({"error": "Invalid path"}), 403
        
        if not os.path.exists(file_path):
            return jsonify({"error": "Image not found"}), 404
        
        return send_from_directory(images_dir, filename)
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    

# ==================== 后端：工作流保存（独立文件）====================
@app.route('/api/workflow/<project_id>', methods=['POST'])
def save_workflow(project_id):
    """保存工作流到独立JSON文件（不触碰项目JSON）"""
    try:
        workflow_data = request.json
        
        # ✅ 创建 workflows 目录
        workflows_dir = Path("workflows")
        workflows_dir.mkdir(exist_ok=True)
        
        # ✅ 保存到独立文件
        workflow_path = workflows_dir / f"{project_id}.json"
        
        with open(workflow_path, 'w', encoding='utf-8') as f:
            json.dump(workflow_data, f, ensure_ascii=False, indent=2)
        
        print(f"✅ 工作流已保存: {workflow_path}")
        
        return jsonify({
            'success': True, 
            'message': '工作流已保存',
            'path': str(workflow_path)
        })
    except Exception as e:
        print(f"❌ 保存工作流失败: {e}")
        traceback.print_exc()
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 后端：加载工作流 ====================
@app.route('/api/workflow/<project_id>', methods=['GET'])
def load_workflow(project_id):
    """从独立文件加载工作流"""
    try:
        workflow_path = Path(f"workflows/{project_id}.json")
        
        if not workflow_path.exists():
            return jsonify({
                'success': False, 
                'error': '工作流文件不存在'
            }), 404
        
        with open(workflow_path, 'r', encoding='utf-8') as f:
            workflow_data = json.load(f)
        
        print(f"✅ 工作流已加载: {workflow_path}")
        
        return jsonify({
            'success': True, 
            'data': workflow_data
        })
    except Exception as e:
        print(f"❌ 加载工作流失败: {e}")
        traceback.print_exc()
        return jsonify({'success': False, 'error': str(e)}), 500


# ==================== 修复：检查工作流是否存在 ====================
@app.route('/api/workflow/<project_id>/exists', methods=['GET'])
def check_workflow_exists(project_id):
    """检查工作流文件是否存在"""
    try:
        workflow_path = Path(f"workflows/{project_id}.json")
        exists = workflow_path.exists()
        
        node_count = 0
        if exists:
            try:
                with open(workflow_path, 'r', encoding='utf-8') as f:
                    data = json.load(f)
                    node_count = len(data.get('workflow', {}).get('nodes', {}))
            except:
                pass
        
        return jsonify({
            'success': True, 
            'exists': exists,
            'node_count': node_count
        })
    except Exception as e:
        print(f"❌ 检查工作流失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500
    
@app.route('/api/generate/workflow', methods=['POST'])
def generate_workflow():
    """从工程生成工作流"""
    try:
        data = request.json
        project_id = data.get('project_id')
        
        if not project_id:
            return jsonify({"success": False, "error": "缺少 project_id"}), 400
        
        # 加载工程
        project = pm.load(project_id)
        
        # 生成工作流
        workflow = WorkflowGenerator.from_project(project)
        
        print(f"✅ 工作流已生成: {len(workflow['nodes'])} 个节点")
        
        return jsonify({
            "success": True,
            "workflow": workflow
        })
        
    except Exception as e:
        print(f"❌ 生成工作流失败: {e}")
        traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500

@app.route('/api/grid/split', methods=['POST'])
def grid_split():
    """宫格切分 - 持久化版本"""
    try:
        data = request.json
        source_path = data.get('source_path')  # 本地路径
        grid_type = int(data.get('grid_type'))  # 4/9/16
        node_id = data.get('node_id')  # ✅ 新增：节点ID
        project_id = data.get('project_id')  # ✅ 新增：工程ID
        
        # 验证
        if grid_type not in [4, 9, 16]:
            return jsonify({"success": False, "error": "grid_type必须是4/9/16"}), 400
        
        # 打开图片
        img = Image.open(source_path)
        
        # 验证正方形
        if img.width != img.height:
            return jsonify({"success": False, "error": "图片必须是正方形"}), 400
        
        # 计算切分参数
        n = int(grid_type ** 0.5)  # 4->2, 9->3, 16->4
        block_size = img.width // n
        
        # ✅ 输出目录：保存到工程目录（持久化）
        if project_id and node_id:
            output_dir = Path(f"images/{project_id}/grid_splits/{node_id}")
        else:
            output_dir = Path(f"images/grid_splits/{node_id or uuid.uuid4().hex}")
        
        output_dir.mkdir(parents=True, exist_ok=True)
        
        # 切分并保存
        results = []
        for row in range(n):
            for col in range(n):
                left = col * block_size
                top = row * block_size
                right = left + block_size
                bottom = top + block_size
                
                crop = img.crop((left, top, right, bottom))
                
                index = row * n + col + 1
                filename = f"{index}.png"
                filepath = output_dir / filename
                crop.save(filepath)
                
                results.append({
                    "index": index,
                    "path": str(filepath),
                    "url": public_url(str(filepath).replace(os.sep, '/'))
                })
        
        return jsonify({
            "success": True,
            "results": results
        })
        
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

    

@app.route('/api/comfyui/upscale', methods=['POST'])
def comfyui_upscale():
    """ComfyUI 4x 放大"""
    try:
        data = request.json
        source_image = data.get('source_image')
        
        if not source_image:
            return jsonify({"success": False, "error": "缺少图片"}), 400
        
        # 转换为本地路径
        source_path = strip_public_base(source_image)
        
        print(f"🔍 开始 ComfyUI 放大: {source_path}")
        
        # 调用 ComfyUI API（返回完整路径）
        result_path = upscale_4x(source_path)
        
        # ✅ 修复：result_path 已经是完整路径，转换为相对路径
        relative_path = result_path.replace(str(Path.cwd()) + os.sep, '').replace(os.sep, '/')
        result_url = public_url(relative_path)
        
        print(f"✅ 放大完成: {result_url}")
        
        return jsonify({
            "success": True,
            "image_path": relative_path,
            "image_url": result_url
        })
        
    except Exception as e:
        print(f"❌ ComfyUI 放大失败: {e}")
        traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/comfyui/qwen-i2i', methods=['POST'])
def comfyui_qwen_i2i():
    """ComfyUI Qwen 图生图"""
    try:
        data = request.json
        source_image = data.get('source_image')
        prompt = data.get('prompt', '')
        width = data.get('width', 904)
        height = data.get('height', 1600)
        steps = data.get('steps', 4)
        cfg = data.get('cfg', 1.0)
        
        if not source_image:
            return jsonify({"success": False, "error": "缺少图片"}), 400
        
        if not prompt:
            return jsonify({"success": False, "error": "缺少提示词"}), 400
        
        source_path = strip_public_base(source_image)
        
        print(f"🎨 开始 Qwen 图生图: {source_path}")
        print(f"   提示词: {prompt}")
        print(f"   尺寸: {width}x{height}")
        
        result_path = qwen_i2i(source_path, prompt, width, height, steps, cfg)
        
        # ✅ 修复：转换为相对路径
        relative_path = result_path.replace(str(Path.cwd()) + os.sep, '').replace(os.sep, '/')
        result_url = public_url(relative_path)
        
        print(f"✅ 图生图完成: {result_url}")
        
        return jsonify({
            "success": True,
            "image_path": relative_path,
            "image_url": result_url
        })
        
    except Exception as e:
        print(f"❌ Qwen 图生图失败: {e}")
        traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500
    


@app.route('/api/cloud/workflows', methods=['GET'])
def get_cloud_workflows():
    """
    获取所有云端工作流信息
    
    返回:
    {
        "success": true,
        "workflows": {
            "image/28.Z-image": {
                "name": "28.Z-image",
                "description": "文生图",
                "output_type": "images",
                "required_params": [
                    {"name": "prompt", "type": "string"},
                    {"name": "width", "type": "number"},
                    {"name": "height", "type": "number"}
                ]
            },
            "video/22.WAN2.2...": {
                "name": "22.WAN2.2...",
                "description": "图生视频",
                "output_type": "videos",
                "required_params": [
                    {"name": "uploaded_image", "type": "string"},
                    {"name": "prompt", "type": "string"},
                    {"name": "frames", "type": "number"},
                    {"name": "resolution", "type": "number"},
                    {"name": "fps", "type": "number"}
                ]
            }
        }
    }
    """
    try:
        workflows = list_all_workflows_info()
        return jsonify({
            "success": True,
            "workflows": workflows
        })
    except Exception as e:
        print(f"❌ 获取工作流列表失败: {e}")
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/cloud/text-to-image', methods=['POST'])
def cloud_text_to_image():
    """
    云端文生图
    
    请求: {"prompt": "xxx", "width": 720, "height": 1280}
    返回: {"success": true, "image_path": "...", "image_url": "..."}
    """
    try:
        data = request.json
        prompt = data.get('prompt')
        width = data.get('width', 720)
        height = data.get('height', 1280)
        
        if not prompt:
            return jsonify({"success": False, "error": "缺少提示词"}), 400
        
        print(f"\n🎨 云端文生图: {prompt[:30]}... ({width}x{height})")
        
        result_path = text_to_image(prompt=prompt, width=width, height=height)
        result_url = public_url(result_path.replace(os.sep, '/'))
        
        return jsonify({
            "success": True,
            "image_path": result_path.replace(os.sep, '/'),
            "image_url": result_url
        })
        
    except Exception as e:
        print(f"❌ 云端文生图失败: {e}")
        traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/cloud/image-to-video', methods=['POST'])
def cloud_image_to_video():
    """
    云端图生视频
    
    请求: {
        "image_path": "images/xxx.png",
        "prompt": "xxx",
        "frames": 3,
        "resolution": 1024,
        "fps": 30
    }
    返回: {"success": true, "video_path": "...", "video_url": "..."}
    """
    try:
        data = request.json
        image_path = data.get('image_path')
        prompt = data.get('prompt')
        frames = data.get('frames', 3)
        resolution = data.get('resolution', 1024)
        fps = data.get('fps', 30)
        
        if not image_path:
            return jsonify({"success": False, "error": "缺少图片"}), 400
        if not prompt:
            return jsonify({"success": False, "error": "缺少提示词"}), 400
        
        # 转换为本地路径
        local_path = strip_public_base(image_path)
        
        print(f"\n🎬 云端图生视频: {prompt[:30]}... ({frames}帧@{fps}fps)")
        
        result_path = image_to_video(
            image_path=local_path,
            prompt=prompt,
            frames=frames,
            resolution=resolution,
            fps=fps
        )
        
        result_url = public_url(result_path.replace(os.sep, '/'))
        
        return jsonify({
            "success": True,
            "video_path": result_path.replace(os.sep, '/'),
            "video_url": result_url
        })
        
    except Exception as e:
        print(f"❌ 云端图生视频失败: {e}")
        traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500
    

@app.route('/api/cloud/upscale', methods=['POST'])
def cloud_upscale():
    """
    云端图片放大
    
    请求: {"image_path": "images/xxx.png", "scale": 4}
    返回: {"success": true, "image_path": "...", "image_url": "..."}
    """
    try:
        data = request.json
        image_path = data.get('image_path')
        scale = data.get('scale', 4)
        
        if not image_path:
            return jsonify({"success": False, "error": "缺少图片"}), 400
        
        local_path = strip_public_base(image_path)
        
        print(f"\n📐 云端放大: {scale}x")
        
        result_path = upscale_image(image_path=local_path, scale=scale)
        result_url = public_url(result_path.replace(os.sep, '/'))
        
        return jsonify({
            "success": True,
            "image_path": result_path.replace(os.sep, '/'),
            "image_url": result_url
        })
        
    except Exception as e:
        print(f"❌ 云端放大失败: {e}")
        traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/cloud/edit-image', methods=['POST'])
def cloud_edit_image():
    """
    云端图片编辑
    
    请求: {"image_path": "images/xxx.png", "prompt": "变成油画风格"}
    返回: {"success": true, "image_path": "...", "image_url": "..."}
    """
    try:
        data = request.json
        image_path = data.get('image_path')
        prompt = data.get('prompt')
        
        if not image_path:
            return jsonify({"success": False, "error": "缺少图片"}), 400
        if not prompt:
            return jsonify({"success": False, "error": "缺少提示词"}), 400
        
        local_path = strip_public_base(image_path)
        
        print(f"\n✏️ 云端编辑: {prompt[:30]}...")
        
        result_path = edit_image(image_path=local_path, prompt=prompt)
        result_url = public_url(result_path.replace(os.sep, '/'))
        
        return jsonify({
            "success": True,
            "image_path": result_path.replace(os.sep, '/'),
            "image_url": result_url
        })
        
    except Exception as e:
        print(f"❌ 云端编辑失败: {e}")
        traceback.print_exc()
        return jsonify({"success": False, "error": str(e)}), 500
    

# ==================== Veo 视频生成 API ====================

@app.route('/api/generate/veo-video', methods=['POST'])
def generate_veo_video():
    """
    Veo 视频生成 - 支持文生视频和参考图生视频
    
    请求参数:
    {
        "prompt": "视频描述",
        "model": "veo_3_1-fast",  // 可选: veo_3_1, veo_3_1-4K, veo_3_1-fast, veo_3_1-fast-4K
        "size": "720x1280",        // 可选: 720x1280 或 1280x720
        "save_path": "videos/xxx.mp4",
        "reference_images": [],    // 可选: 参考图路径列表（1-3张）
        "reference_urls": []       // 可选: 参考图URL列表（1-3张）
    }
    
    返回:
    {
        "success": true,
        "video_path": "videos/xxx.mp4",
        "video_url": "http://localhost:5001/videos/xxx.mp4"
    }
    """
    try:
        data = request.json
        prompt = data.get('prompt')
        model = data.get('model', 'veo_3_1-fast')
        size = data.get('size', '720x1280')
        save_path = data.get('save_path')
        reference_images = data.get('reference_images', [])
        reference_urls = data.get('reference_urls', [])
        
        print(f"\n{'='*60}")
        print(f"🎬 [Veo 视频生成] 收到请求")
        print(f"{'='*60}")
        print(f"   模型: {model}")
        print(f"   尺寸: {size}")
        print(f"   提示词: {prompt[:60]}...")
        
        # 参数验证
        if not prompt or not prompt.strip():
            return jsonify({"success": False, "error": "提示词不能为空"}), 400
        
        if not save_path:
            # 自动生成保存路径
            save_dir = Path("videos")
            save_dir.mkdir(exist_ok=True)
            save_path = f"videos/{uuid.uuid4().hex[:8]}.mp4"
        
        # 处理参考图
        image_paths = []
        temp_files = []
        
        # 1. 处理本地路径
        if reference_images:
            print(f"   📎 本地参考图: {len(reference_images)} 张")
            for img_path in reference_images:
                # 转换为本地路径
                local_path = strip_public_base(img_path)
                image_paths.append(local_path)
        
        # 2. 处理 URL（下载到本地）
        if reference_urls:
            print(f"   🔗 URL参考图: {len(reference_urls)} 张")
            for url in reference_urls:
                try:
                    # 下载到临时目录
                    temp_dir = Path("temp_downloads")
                    temp_dir.mkdir(exist_ok=True)
                    
                    local_path = download_image(url, str(temp_dir / f"{uuid.uuid4().hex}.png"))
                    image_paths.append(local_path)
                    temp_files.append(local_path)
                except Exception as e:
                    print(f"   ⚠️ 下载失败: {e}")
        
        # 验证参考图数量
        if image_paths:
            if len(image_paths) > 3:
                return jsonify({"success": False, "error": "参考图最多支持3张"}), 400
            print(f"   → 共 {len(image_paths)} 张参考图")
        else:
            print(f"   → 文生视频（无参考图）")
        
        # 调用 Veo API
        print(f"\n🎬 开始生成视频...")
        veo_gen = VideoGenerator()
        
        result_path = veo_gen.generate(
            prompt=prompt,
            model=model,
            size=size,
            images=image_paths if image_paths else None,
            save_path=save_path
        )
        
        # 清理临时文件
        for temp_file in temp_files:
            try:
                if Path(temp_file).exists():
                    Path(temp_file).unlink()
                    print(f"   🗑️ 删除临时文件: {Path(temp_file).name}")
            except Exception as e:
                print(f"   ⚠️ 清理失败: {e}")
        
        # 生成 URL
        result_url = public_url(result_path.replace(os.sep, '/'))
        
        print(f"\n{'='*60}")
        print(f"✅ 视频生成成功")
        print(f"{'='*60}")
        print(f"   保存路径: {result_path}")
        print(f"   访问URL: {result_url}")
        print(f"{'='*60}\n")
        
        return jsonify({
            "success": True,
            "video_path": result_path.replace(os.sep, '/'),
            "video_url": result_url
        })
        
    except Exception as e:
        print(f"\n{'='*60}")
        print(f"❌ 视频生成失败")
        print(f"{'='*60}")
        print(f"   错误: {e}")
        traceback.print_exc()
        print(f"{'='*60}\n")
        
        # 清理临时文件
        for temp_file in temp_files:
            try:
                if Path(temp_file).exists():
                    Path(temp_file).unlink()
            except:
                pass
        
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/veo/models', methods=['GET'])
def get_veo_models():
    """
    获取可用的 Veo 模型列表
    
    返回:
    {
        "success": true,
        "models": [
            {"id": "veo_3_1", "name": "Veo 3.1 标准版", "description": "标准质量"},
            {"id": "veo_3_1-4K", "name": "Veo 3.1 4K版", "description": "4K高清"},
            {"id": "veo_3_1-fast", "name": "Veo 3.1 快速版", "description": "快速生成"},
            {"id": "veo_3_1-fast-4K", "name": "Veo 3.1 快速4K版", "description": "快速4K"}
        ],
        "sizes": ["720x1280", "1280x720"]
    }
    """
    return jsonify({
        "success": True,
        "models": [
            {
                "id": "veo_3_1",
                "name": "Veo 3.1 标准版",
                "description": "标准质量，适合常规使用"
            },
            {
                "id": "veo_3_1-4K",
                "name": "Veo 3.1 4K版",
                "description": "4K高清，画质最佳"
            },
            {
                "id": "veo_3_1-fast",
                "name": "Veo 3.1 快速版",
                "description": "快速生成，性价比高（推荐）"
            },
            {
                "id": "veo_3_1-fast-4K",
                "name": "Veo 3.1 快速4K版",
                "description": "快速4K，兼顾速度和质量"
            }
        ],
        "sizes": ["720x1280", "1280x720"]
    })


# ==================== 视频文件服务 ====================
@app.route('/videos/<path:filename>', methods=['GET'])
def serve_videos(filename):
    """提供视频文件服务"""
    try:
        videos_dir = Path("videos")
        file_path = videos_dir / filename
        
        if not file_path.exists():
            return jsonify({"error": "Video not found"}), 404
        
        return send_from_directory(str(videos_dir), filename)
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    

# ==================== 静态文件路由（最后添加，避免拦截API）====================
@app.route('/')
def serve_homepage():
    """提供首页"""
    index_path = os.path.join(BASE_DIR, 'index.html')
    if not os.path.exists(index_path):
        return jsonify({"error": "index.html not found"}), 404
    return send_from_directory(BASE_DIR, 'index.html')

@app.route('/js/<path:filename>')
def serve_javascript(filename):
    """提供 JavaScript 文件"""
    js_dir = os.path.join(BASE_DIR, 'js')
    file_path = os.path.join(js_dir, filename)
    
    if not os.path.exists(file_path):
        print(f"❌ JS 文件不存在: {file_path}")
        return jsonify({"error": f"JS file not found: {filename}"}), 404
    
    print(f"✅ 提供 JS 文件: {filename}")
    return send_from_directory(js_dir, filename)

@app.route('/styles.css')
def serve_css_file():
    """提供 CSS 文件"""
    css_path = os.path.join(BASE_DIR, 'styles.css')
    
    if not os.path.exists(css_path):
        print(f"⚠️ CSS 文件不存在: {css_path}")
        # CSS 不存在不是致命错误，返回空文件
        return "", 200, {'Content-Type': 'text/css'}
    
    return send_from_directory(BASE_DIR, 'styles.css')

# ==================== 启动服务器 ====================
if __name__ == '__main__':
    print("""
    ╔══════════════════════════════════════════╗
    ║  AI动画剧情工程管理器 - Backend API v2.0 ║
    ╠══════════════════════════════════════════╣
    ║  服务地址: http://localhost:5001         ║
    ║  API文档: http://localhost:5001/api/health ║
    ╚══════════════════════════════════════════╝
    """)
    
    app.run(
        host='0.0.0.0',
        port=5001,
        debug=True,
        threaded=True,
        use_reloader=False
    )
