"""
AI动画剧情工程管理器 - Backend API v2.0
✅ Flask REST API
✅ 保留所有原有功能
✅ 实时进度推送 (SSE)
"""

from flask import Flask, request, jsonify, send_file, send_from_directory, Response
from flask_cors import CORS
import json
from pathlib import Path
from datetime import datetime
from openai import OpenAI
import time
import requests
import uuid
import io
import traceback
import os

# ==================== 配置 ====================
DEEPSEEK_API_KEY = ""
GRSAI_API_KEY = ""
GRSAI_HOST = "https://grsai.dakka.com.cn"
IMAGE_UPLOAD_SERVER = "http://43.143.145.118:8085"
TIMEOUT = 30000

# 生图api
from image_api import (
    ImageGenerator as NewImageGenerator,  # 新的统一生成器
    GRSImageAPI,
    YunwuBananaAPI, 
    YunwuMJAPI,
    upload_image_to_server,
    download_image
)


# ==================== Flask 初始化 ====================
app = Flask(__name__)
CORS(app)  # 允许跨域请求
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
# ==================== 图片上传中转 ====================
def upload_image_to_server(image_path):
    """上传图片到中转服务器获取URL"""
    try:
        upload_url = f"{IMAGE_UPLOAD_SERVER.rstrip('/')}/upload/image"
        
        ext = Path(image_path).suffix.lower()
        mime_type_map = {
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.gif': 'image/gif',
            '.webp': 'image/webp'
        }
        mime_type = mime_type_map.get(ext, 'image/png')
        
        with open(image_path, 'rb') as f:
            files = {'image': (Path(image_path).name, f, mime_type)}
            response = requests.post(
                upload_url,
                files=files,
                headers={"ngrok-skip-browser-warning": "true"},
                timeout=60
            )
        
        if response.status_code == 200:
            result = response.json()
            return result.get('url') or result.get('data', {}).get('url')
        else:
            raise Exception(f"上传失败: HTTP {response.status_code}")
    except Exception as e:
        raise Exception(f"图片上传失败: {e}")


# ==================== 图片生成API ====================
class ImageGenerator:
    """图片生成器(支持图生图)"""
    
    def __init__(self, progress_callback=None):
        self.api_key = GRSAI_API_KEY
        self.api_host = GRSAI_HOST
        self.timeout = TIMEOUT
        self.progress_callback = progress_callback  # 进度回调函数
    
    def generate_id(self):
        return str(uuid.uuid4())[:8]
    
    def download_image(self, image_url, save_path):
        """下载图片到指定路径"""
        response = requests.get(image_url, timeout=60)
        response.raise_for_status()
        
        Path(save_path).parent.mkdir(parents=True, exist_ok=True)
        
        with open(save_path, "wb") as f:
            f.write(response.content)
        
        return save_path
    
    def poll_result(self, task_id):
        """轮询任务结果"""
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}"
        }
        
        start_time = time.time()
        last_progress = -1
        
        while True:
            if time.time() - start_time > self.timeout:
                raise TimeoutError(f"生成超时（{self.timeout}秒）")
            
            response = requests.post(
                f"{self.api_host}/v1/draw/result",
                json={"id": task_id},
                headers=headers,
                timeout=10
            )
            response.raise_for_status()
            
            result = response.json()
            
            if result.get("code") != 0:
                raise Exception(f"查询失败: {result.get('msg')}")
            
            data = result["data"]
            status = data.get("status")
            progress = data.get("progress", 0)
            
            # 调用进度回调
            if progress != last_progress and self.progress_callback:
                self.progress_callback(progress)
                last_progress = progress
            
            if status == "succeeded":
                return data
            
            elif status == "failed":
                error = f"{data.get('failure_reason')}: {data.get('error')}"
                raise Exception(error)
            
            time.sleep(2)
    
    def generate(self, prompt, model="sora-image", size="1:1", reference_urls=None, save_path=None, is_storyboard=False):
        """生成图片(支持图生图)"""
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}"
        }
        
        # 只在分镜图时添加4宫格前缀
        if is_storyboard and reference_urls:
            storyboard_prefix = "[保持与上传图片完全一致的写实风格,生成四宫格故事画面,画面保持和原图一样的写实风格,呈现必须具备丰富而精彩的分镜与多样景别,包括但不限于:特写、远景、俯拍、仰拍、运动镜头等,以强化紧张感与画面表现力,禁止出现对话旁白。"
            prompt = f"{storyboard_prefix} {prompt}"
        
        # GPT模型
        if model in ["sora-image", "gpt-image-1.5"]:
            payload = {
                "model": model,
                "prompt": prompt,
                "size": size,
                "variants": 1,
                "webHook": "-1",
                "shutProgress": False
            }
            
            if reference_urls:
                payload["urls"] = reference_urls
            
            endpoint = f"{self.api_host}/v1/draw/completions"
        
        # Banana模型
        elif "banana" in model:
            if reference_urls:
                return self.generate(prompt, "sora-image", size, reference_urls, save_path, is_storyboard)
            
            payload = {
                "model": model,
                "prompt": prompt,
                "aspectRatio": size,
                "imageSize": "2K",
                "webHook": "-1",
                "shutProgress": False
            }
            endpoint = f"{self.api_host}/v1/draw/nano-banana"
        
        else:
            raise ValueError(f"不支持的模型: {model}")
        
        response = requests.post(endpoint, json=payload, headers=headers, timeout=30)
        response.raise_for_status()
        
        result = response.json()
        if result.get("code") != 0:
            raise Exception(f"API 错误: {result.get('msg')}")
        
        task_id = result["data"]["id"]
        data = self.poll_result(task_id)
        
        # 获取图片URL
        if model in ["sora-image", "gpt-image-1.5"]:
            image_url = data.get("url")
        else:
            results = data.get("results", [])
            if not results:
                raise Exception("未获取到图片")
            image_url = results[0].get("url")
        
        if not image_url:
            raise Exception("未获取到图片 URL")
        
        if not save_path:
            save_path = f"temp_{self.generate_id()}.png"
        
        return self.download_image(image_url, save_path)


# ==================== LLM API ====================
class LLMClient:
    """统一的LLM客户端"""
    
    def __init__(self, provider="deepseek"):
        self.provider = provider
        
        if provider == "deepseek":
            self.client = OpenAI(
                api_key=DEEPSEEK_API_KEY,
                base_url="https://api.deepseek.com"
            )
            self.model = "deepseek-chat"
        
        elif provider == "gemini":
            self.client = OpenAI(
                api_key=GRSAI_API_KEY,
                base_url="https://grsaiapi.com/v1"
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
    """解析Step4的人物场景提示词"""
    result = {"characters": {}, "scenes": {}}
    
    lines = text.split("\n")
    current_section = None
    current_char = None
    current_scene = None
    
    for line in lines:
        line = line.strip()
        
        if not line:
            continue
        
        if "人物" in line or "Character" in line:
            current_section = "character"
            continue
        elif "场景" in line or "Scene" in line or "环境" in line:
            current_section = "scene"
            continue
        
        if current_section == "character":
            if line.endswith("：") or line.endswith(":"):
                current_char = line.rstrip("：:")
                result["characters"][current_char] = {"prompt": "", "base_img": "", "view_img": ""}
                continue
            
            if current_char and (":" in line or "：" in line):
                if any(keyword in line.lower() for keyword in ["people", "prompt", "提示词"]):
                    prompt = line.split(":", 1)[-1].split("：", 1)[-1].strip().strip('"').strip("'")
                    if prompt:
                        result["characters"][current_char]["prompt"] = prompt
        
        elif current_section == "scene":
            if line.endswith("：") or line.endswith(":"):
                current_scene = line.rstrip("：:")
                result["scenes"][current_scene] = {"prompt": "", "img": ""}
                continue
            
            if current_scene and (":" in line or "：" in line):
                if any(keyword in line.lower() for keyword in ["local", "prompt", "提示词", "场景"]):
                    prompt = line.split(":", 1)[-1].split("：", 1)[-1].strip().strip('"').strip("'")
                    if prompt:
                        result["scenes"][current_scene]["prompt"] = prompt
    
    return result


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
- segment_id: 分镜ID
- time_range: 时间范围
- edesc: 图片生成提示词(英文,详细描述画面)
- videodesc: 视频生成提示词  
- cap: 分镜描述
- js: 出现的角色(用逗号分隔,如"js1,js2")
- local: 场景名称

只输出JSON数组，不要有其他文字。

视频文案：
{script}

主题：
{theme}"""

    @staticmethod
    def step4_template(base_json):
        return f"""你是一个专业的AI图像提示词专家。
请从以下分镜JSON中提取所有人物和场景，并生成英文生图提示词。

重要规则：
1. 场景名称必须从分镜JSON的"local"字段提取，不要自己编造
2. 每个不同的场景都要单独列出
3. local提示词要详细描述场景环境（不是室内名称）

输出格式（严格按照此格式）：
人物形象提示词：
js1：
people: "英文生图提示词,详细描述外貌、服装、气质"

js2：
people: "英文生图提示词,详细描述外貌、服装、气质"

场景环境提示词：
[从JSON的local字段提取的场景名]：
local: "英文生图提示词,详细描述场景的环境、光线、氛围、地形、建筑风格等"

[另一个场景名]：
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

只输出JSON数组。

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
            if cleaned.startswith("```"):
                lines = cleaned.split("\n")
                cleaned = "\n".join(lines[1:-1])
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
            if cleaned.startswith("```"):
                lines = cleaned.split("\n")
                cleaned = "\n".join(lines[1:-1])
            json_data = json.loads(cleaned)
            return json_data, conversation
        except:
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
            
            "one_click_settings": {
                "model": "sora-image",
                "character_size": "1:1",
                "scene_size": "16:9",
                "storyboard_size": "16:9"
            }
        }
        
        self._save(data)
        return data
    
    def load(self, project_id):
        filepath = self.projects_dir / f"{project_id}.json"
        with open(filepath, 'r', encoding='utf-8') as f:
            data = json.load(f)
            if "one_click_settings" not in data:
                data["one_click_settings"] = {
                    "model": "sora-image",
                    "character_size": "1:1",
                    "scene_size": "16:9",
                    "storyboard_size": "16:9"
                }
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
    
    def update_one_click_settings(self, data, settings):
        data["one_click_settings"].update(settings)
        self._save(data)
        return data


# ==================== 辅助函数 ====================
def extract_characters_from_segments(segments):
    chars = set()
    for seg in segments:
        if seg.get("js"):
            chars.update(seg["js"].split(","))
    return sorted(chars)

def extract_scenes_from_segments(segments):
    scenes = set()
    for seg in segments:
        if seg.get("local"):
            scenes.add(seg["local"])
    return sorted(scenes)


# ==================== 全局实例 ====================
pm = ProjectManager()
agent = StoryAgent()


# ==================== Flask API 路由 ====================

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
    
    # ✅ 在外部获取 request 数据
    try:
        data = request.get_json()
        project_id = data.get('project_id')
        
        if not project_id:
            return jsonify({"success": False, "error": "Missing project_id"}), 400
        
        # ✅ 在外部加载工程
        proj = pm.load(project_id)
        
    except Exception as e:
        return jsonify({"success": False, "error": f"加载工程失败: {str(e)}"}), 400
    
    # ✅ 生成器函数（内部不使用 request）
    def generate():
        try:
            # Step 1
            yield f"data: {json.dumps({'step': 1, 'message': '生成文案提示词...'})}\n\n"
            step1, conv1 = agent.step1_generate_script_prompt(proj['theme'])
            proj_updated = pm.add_conversation(proj, conv1)
            
            # Step 2
            yield f"data: {json.dumps({'step': 2, 'message': '生成文案...'})}\n\n"
            step2, conv2 = agent.step2_generate_script(step1)
            proj_updated = pm.update_script(proj_updated, step2)
            proj_updated = pm.add_conversation(proj_updated, conv2)
            
            # Step 3
            yield f"data: {json.dumps({'step': 3, 'message': '生成基础分镜...'})}\n\n"
            step3, conv3 = agent.step3_generate_base_storyboard(step2, proj_updated['theme'])
            proj_updated = pm.add_conversation(proj_updated, conv3)
            
            # Step 4
            yield f"data: {json.dumps({'step': 4, 'message': '提取人物场景...'})}\n\n"
            step4, conv4, parsed = agent.step4_extract_characters_scenes(step3)
            proj_updated = pm.add_conversation(proj_updated, conv4)
            
            if parsed["characters"]:
                proj_updated = pm.update_characters_batch(proj_updated, parsed["characters"])
            if parsed["scenes"]:
                proj_updated = pm.update_scenes_batch(proj_updated, parsed["scenes"])
            
            # Step 5
            yield f"data: {json.dumps({'step': 5, 'message': '生成完整分镜...'})}\n\n"
            step5, conv5 = agent.step5_generate_final_storyboard(step3, step4)
            proj_updated = pm.add_conversation(proj_updated, conv5)
            
            if isinstance(step5, list):
                proj_updated = pm.update_segments(proj_updated, step5)
            
            # 完成
            yield f"data: {json.dumps({'step': 6, 'message': '完成!', 'project': proj_updated})}\n\n"
            
        except Exception as e:
            print(f"❌ 生成剧本错误: {e}")
            traceback.print_exc()
            yield f"data: {json.dumps({'error': str(e)})}\n\n"
    
    return Response(
        generate(),
        mimetype='text/event-stream',
        headers={
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no'
        }
    )


@app.route('/api/generate/image', methods=['POST'])
def generate_image():
    """生成单张图片"""
    try:
        data = request.json
        prompt = data.get('prompt')
        model = data.get('model', 'sora-image')
        size = data.get('size', '1:1')
        reference_urls = data.get('reference_urls')
        save_path = data.get('save_path')
        is_storyboard = data.get('is_storyboard', False)
        
        img_gen = ImageGenerator()
        result_path = img_gen.generate(
            prompt, model, size, reference_urls, save_path, is_storyboard
        )
        
        return jsonify({
            "success": True,
            "image_path": result_path
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route('/api/generate/batch', methods=['POST'])
def generate_batch():
    """一键生成所有素材 - 并发版本"""
    
    # ✅ 在外部获取数据
    try:
        data = request.get_json()
        project_id = data.get('project_id')
        mode = data.get('mode', 'simple')
        
        if not project_id:
            return jsonify({"success": False, "error": "Missing project_id"}), 400
        
        # ✅ 在外部加载工程
        proj = pm.load(project_id)
        
    except Exception as e:
        return jsonify({"success": False, "error": f"加载工程失败: {str(e)}"}), 400
    
    # ✅ 生成器函数
    def generate():
        try:
            import concurrent.futures
            from pathlib import Path
            
            settings = proj.get("one_click_settings", {})
            model = settings.get("model", "sora-image")
            char_size = settings.get("character_size", "1:1")
            scene_size = settings.get("scene_size", "16:9")
            story_size = settings.get("storyboard_size", "16:9")
            
            characters = extract_characters_from_segments(proj["segments"])
            scenes = extract_scenes_from_segments(proj["segments"])
            
            # 统计任务
            todo_base = sum(1 for c in characters if not proj["characters"].get(c, {}).get("base_img"))
            todo_view = sum(1 for c in characters if not proj["characters"].get(c, {}).get("view_img"))
            todo_scene = sum(1 for s in scenes if not proj["scenes"].get(s, {}).get("img"))
            todo_segment = sum(1 for seg in proj["segments"] if not seg.get("img")) if mode == "advanced" else 0
            
            total_steps = todo_base + todo_view + todo_scene + todo_segment
            current_step = 0
            
            if total_steps == 0:
                yield f"data: {json.dumps({'message': '所有素材已生成', 'progress': 100})}\n\n"
                return
            
            proj_updated = proj
            
            # ✅ 1. 并发生成人物基础图
            if todo_base > 0:
                def generate_char_base(char_id):
                    char = proj_updated["characters"].get(char_id, {})
                    if char.get("base_img"):
                        return None
                    
                    prompt = char.get("prompt", "")
                    if not prompt:
                        return None
                    
                    try:
                        img_gen = ImageGenerator()
                        save_path = f"images/{proj_updated['id']}/characters/{char_id}_base.png"
                        img_path = img_gen.generate(prompt, model, char_size, None, save_path)
                        return (char_id, {"base_img": img_path})
                    except Exception as e:
                        print(f"⚠️ {char_id} 基础图生成失败: {e}")
                        return None
                
                yield f"data: {json.dumps({'message': f'并发生成 {todo_base} 个人物基础图...', 'progress': 0})}\n\n"
                
                with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
                    futures = {executor.submit(generate_char_base, char_id): char_id for char_id in characters}
                    
                    completed = 0
                    for future in concurrent.futures.as_completed(futures):
                        result = future.result()
                        if result:
                            char_id, updates = result
                            proj_updated = pm.update_character(proj_updated, char_id, updates)
                        
                        completed += 1
                        current_step += 1
                        progress = int(current_step / total_steps * 100)
                        
                        yield f"data: {json.dumps({'message': f'人物基础图 {completed}/{todo_base}', 'progress': progress})}\n\n"
            
            # ✅ 2. 并发生成人物多角度图
            if todo_view > 0:
                def generate_char_view(char_id):
                    char = proj_updated["characters"].get(char_id, {})
                    if char.get("view_img"):
                        return None
                    
                    prompt = char.get("prompt", "")
                    base_img = char.get("base_img", "")
                    if not prompt or not base_img:
                        return None
                    
                    try:
                        view_prompt = f"{prompt}, character turnaround, front view, back view, side view, white background, character sheet"
                        save_path = f"images/{proj_updated['id']}/characters/{char_id}_views.png"
                        
                        base_url = upload_image_to_server(base_img)
                        img_gen = ImageGenerator()
                        img_path = img_gen.generate(view_prompt, model, "16:9", [base_url], save_path)
                        
                        return (char_id, {"view_img": img_path})
                    except Exception as e:
                        print(f"⚠️ {char_id} 多角度图生成失败: {e}")
                        return None
                
                yield f"data: {json.dumps({'message': f'并发生成 {todo_view} 个人物多角度图...', 'progress': int(current_step/total_steps*100)})}\n\n"
                
                with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
                    futures = {executor.submit(generate_char_view, char_id): char_id for char_id in characters}
                    
                    completed = 0
                    for future in concurrent.futures.as_completed(futures):
                        result = future.result()
                        if result:
                            char_id, updates = result
                            proj_updated = pm.update_character(proj_updated, char_id, updates)
                        
                        completed += 1
                        current_step += 1
                        progress = int(current_step / total_steps * 100)
                        
                        yield f"data: {json.dumps({'message': f'人物多角度图 {completed}/{todo_view}', 'progress': progress})}\n\n"
            
            # ✅ 3. 并发生成场景图
            if todo_scene > 0:
                def generate_scene_img(scene_id):
                    scene = proj_updated["scenes"].get(scene_id, {})
                    if scene.get("img"):
                        return None
                    
                    prompt = scene.get("prompt", "")
                    if not prompt:
                        return None
                    
                    try:
                        save_path = f"images/{proj_updated['id']}/scenes/{scene_id}.png"
                        img_gen = ImageGenerator()
                        img_path = img_gen.generate(prompt, model, scene_size, None, save_path)
                        return (scene_id, {"img": img_path})
                    except Exception as e:
                        print(f"⚠️ 场景 {scene_id} 生成失败: {e}")
                        return None
                
                yield f"data: {json.dumps({'message': f'并发生成 {todo_scene} 个场景图...', 'progress': int(current_step/total_steps*100)})}\n\n"
                
                with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
                    futures = {executor.submit(generate_scene_img, scene_id): scene_id for scene_id in scenes}
                    
                    completed = 0
                    for future in concurrent.futures.as_completed(futures):
                        result = future.result()
                        if result:
                            scene_id, updates = result
                            proj_updated = pm.update_scene(proj_updated, scene_id, updates)
                        
                        completed += 1
                        current_step += 1
                        progress = int(current_step / total_steps * 100)
                        
                        yield f"data: {json.dumps({'message': f'场景图 {completed}/{todo_scene}', 'progress': progress})}\n\n"
            
            # ✅ 4. 并发生成分镜图（高级模式）
            if mode == "advanced" and todo_segment > 0:
                def generate_segment_img(seg):
                    if seg.get("img"):
                        return None
                    
                    seg_id = seg["segment_id"]
                    edesc = seg.get("edesc", "")
                    js_ids = seg.get("js", "").split(",")
                    scene_id = seg.get("local", "")
                    
                    if not edesc:
                        return None
                    
                    try:
                        reference_urls = []
                        
                        for js_id in js_ids:
                            char = proj_updated["characters"].get(js_id, {})
                            view_img = char.get("view_img", "")
                            if view_img and Path(view_img).exists():
                                url = upload_image_to_server(view_img)
                                reference_urls.append(url)
                        
                        scene = proj_updated["scenes"].get(scene_id, {})
                        scene_img = scene.get("img", "")
                        if scene_img and Path(scene_img).exists():
                            url = upload_image_to_server(scene_img)
                            reference_urls.append(url)
                        
                        save_path = f"images/{proj_updated['id']}/storyboard/segment_{seg_id}.png"
                        
                        img_gen = ImageGenerator()
                        img_path = img_gen.generate(edesc, model, story_size, reference_urls, save_path, is_storyboard=True)
                        
                        return (seg_id, img_path)
                    except Exception as e:
                        print(f"⚠️ 分镜 {seg_id} 生成失败: {e}")
                        return None
                
                yield f"data: {json.dumps({'message': f'并发生成 {todo_segment} 个分镜图...', 'progress': int(current_step/total_steps*100)})}\n\n"
                
                with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
                    futures = {executor.submit(generate_segment_img, seg): seg for seg in proj_updated["segments"]}
                    
                    completed = 0
                    for future in concurrent.futures.as_completed(futures):
                        result = future.result()
                        if result:
                            seg_id, img_path = result
                            proj_updated = pm.update_segment_image(proj_updated, seg_id, img_path)
                        
                        completed += 1
                        current_step += 1
                        progress = int(current_step / total_steps * 100)
                        
                        yield f"data: {json.dumps({'message': f'分镜图 {completed}/{todo_segment}', 'progress': progress})}\n\n"
            
            # ✅ 最后必须发送完成消息
            yield f"data: {json.dumps({'message': '完成!', 'progress': 100, 'project': proj_updated})}\n\n"
            
        except Exception as e:
            print(f"❌ 批量生成错误: {e}")
            traceback.print_exc()
            yield f"data: {json.dumps({'error': str(e)})}\n\n"
    
    # ✅ 必须返回Response对象
    return Response(
        generate(),
        mimetype='text/event-stream',
        headers={
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no',
            'Connection': 'keep-alive'
        }
    )


@app.route('/api/upload/image', methods=['POST'])
def upload_image():
    """上传图片"""
    try:
        if 'image' not in request.files:
            return jsonify({"success": False, "error": "未找到图片"}), 400
        
        file = request.files['image']
        if file.filename == '':
            return jsonify({"success": False, "error": "文件名为空"}), 400
        
        # 保存文件
        upload_dir = Path("uploads")
        upload_dir.mkdir(exist_ok=True)
        
        filename = f"{uuid.uuid4().hex}_{file.filename}"
        filepath = upload_dir / filename
        file.save(filepath)
        
        return jsonify({
            "success": True,
            "path": str(filepath),
            "filename": filename
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500




@app.route('/api/upload/reference', methods=['POST'])
def upload_reference():
    """上传参考图到中转服务器"""
    try:
        data = request.json
        image_path = data.get('image_path')
        
        if not image_path:
            return jsonify({"success": False, "error": "缺少图片路径"}), 400
        
        print(f"📤 上传参考图: {image_path}")
        
        # 上传到中转服务器
        url = upload_image_to_server(image_path)
        
        print(f"✅ 上传成功: {url}")
        
        return jsonify({
            "success": True,
            "url": url
        })
        
    except Exception as e:
        print(f"❌ 上传失败: {e}")
        return jsonify({"success": False, "error": str(e)}), 500
    

@app.route('/api/settings/llm', methods=['POST'])
def update_llm_provider():
    """切换 LLM 提供商"""
    try:
        data = request.json
        provider = data.get('provider', 'deepseek')
        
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

# ==================== 启动服务器 ====================
if __name__ == '__main__':
    print("""
    ╔══════════════════════════════════════════╗
    ║  AI动画剧情工程管理器 - Backend API v2.0 ║
    ╠══════════════════════════════════════════╣
    ║  服务地址: http://localhost:5000         ║
    ║  API文档: http://localhost:5000/api/health ║
    ╚══════════════════════════════════════════╝
    """)
    
    app.run(
        host='0.0.0.0',
        port=5001,
        debug=True,
        threaded=True
    )