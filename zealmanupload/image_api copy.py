"""
图像生成API集合
支持平台：GRS、云雾香蕉、云雾MJ
"""

import requests
import time
import uuid
import base64
from pathlib import Path
from PIL import Image

# ==================== 配置 ====================
GRSAI_API_KEY = ""
GRSAI_HOST = "https://grsai.dakka.com.cn"


YUNWU_xj_API_KEY = ""  # 👈 云雾通用Key（香蕉等模型）
YUNWU_MJ_API_KEY = ""  # 👈 云雾MJ专用Key
YUNWU_HOST = "https://yunwu.ai"

IMAGE_UPLOAD_SERVER = "http://43.143.145.118:8085"
TIMEOUT = 600


# ==================== 辅助函数 ====================
def download_image(url, save_path):
    """下载图片到本地（带重试）"""
    max_retries = 3
    
    for attempt in range(max_retries):
        try:
            print(f"📥 [下载] 尝试 {attempt + 1}/{max_retries}: {url[:80]}...")
            
            response = requests.get(url, timeout=120, stream=True)  # ✅ 增加超时，使用stream
            response.raise_for_status()
            
            Path(save_path).parent.mkdir(parents=True, exist_ok=True)
            
            # ✅ 使用stream方式下载，避免大文件内存溢出
            with open(save_path, "wb") as f:
                for chunk in response.iter_content(chunk_size=8192):
                    if chunk:
                        f.write(chunk)
            
            print(f"✅ 图片已保存: {save_path}")
            return save_path
            
        except Exception as e:
            if attempt < max_retries - 1:
                print(f"⚠️ [下载] 第{attempt + 1}次失败，等待3秒后重试: {e}")
                time.sleep(3)
            else:
                raise Exception(f"下载图片失败（重试{max_retries}次）: {e}")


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
            url = result.get('url') or result.get('data', {}).get('url')
            print(f"✅ 图片已上传: {url}")
            return url
        else:
            raise Exception(f"上传失败: HTTP {response.status_code}")
    except Exception as e:
        raise Exception(f"图片上传失败: {e}")
    
def compress_image_if_needed(image_path, max_size_kb=500):
    """如果图片超过指定大小，则压缩"""
    from PIL import Image
    import io
    
    file_size = Path(image_path).stat().st_size / 1024  # KB
    
    if file_size <= max_size_kb:
        print(f"🔧 [压缩] {image_path} 大小 {file_size:.1f}KB，无需压缩")
        return image_path
    
    print(f"🔧 [压缩] {image_path} 大小 {file_size:.1f}KB，开始压缩...")
    
    # 压缩图片
    img = Image.open(image_path)
    
    # 转换为RGB（如果是RGBA）
    if img.mode == 'RGBA':
        img = img.convert('RGB')
    
    # 计算压缩质量
    quality = int(max_size_kb / file_size * 100)
    quality = max(20, min(95, quality))  # 限制在20-95之间
    
    # 保存压缩后的图片
    compressed_path = str(Path(image_path).parent / f"compressed_{Path(image_path).name}")
    img.save(compressed_path, "JPEG", quality=quality, optimize=True)
    
    new_size = Path(compressed_path).stat().st_size / 1024
    print(f"✅ [压缩] 完成: {file_size:.1f}KB → {new_size:.1f}KB (质量:{quality})")
    
    return compressed_path

def image_to_base64(image_path):
    """图片转base64"""
    try:
        with open(image_path, 'rb') as f:
            img_data = f.read()
            b64 = base64.b64encode(img_data).decode('utf-8')
            
            # 获取文件扩展名
            ext = Path(image_path).suffix.lower()
            mime_type_map = {
                '.png': 'image/png',
                '.jpg': 'image/jpeg',
                '.jpeg': 'image/jpeg',
                '.gif': 'image/gif',
                '.webp': 'image/webp'
            }
            mime_type = mime_type_map.get(ext, 'image/png')
            
            # ✅ 返回带data URI格式的base64
            result = f"data:{mime_type};base64,{b64}"
            print(f"🔧 [Base64] {image_path} -> {len(result)} 字符")
            return result
    except Exception as e:
        raise Exception(f"Base64转换失败 ({image_path}): {e}")


# ==================== GRS平台 ====================
class GRSImageAPI:
    """GRS平台图像生成API"""
    
    def __init__(self, api_key=None, progress_callback=None):
        self.api_key = api_key or GRSAI_API_KEY
        self.host = GRSAI_HOST
        self.progress_callback = progress_callback
        print(f"📍 [GRS] 初始化完成")
    
    def generate(self, prompt, model="sora-image", size="1:1", reference_urls=None, reference_images=None, save_path=None, is_storyboard=False):
        """生成图片"""
        print(f"\n🎨 [GRS] 开始生成")
        print(f"   模型: {model}")
        print(f"   提示词: {prompt[:100]}...")
        print(f"   尺寸: {size}")
        
        # ✅ 兼容 reference_images 参数（忽略它，GRS只用reference_urls）
        if reference_images:
            print(f"⚠️ [GRS] 忽略 reference_images 参数（GRS平台只支持 reference_urls）")
        
        print(f"   参考图: {len(reference_urls) if reference_urls else 0} 张")
        
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}"
        }
        
        # 分镜图前缀
        if is_storyboard and reference_urls:
            prefix = "[保持与上传图片完全一致的写实风格,生成四宫格故事画面,画面保持和原图一样的写实风格,呈现必须具备丰富而精彩的分镜与多样景别,包括但不限于:特写、远景、俯拍、仰拍、运动镜头等,以强化紧张感与画面表现力,禁止出现对话旁白。]"
            prompt = f"{prefix} {prompt}"
        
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
            
            endpoint = f"{self.host}/v1/draw/completions"
        
        # Banana模型
        elif "banana" in model:
            if reference_urls:
                print("⚠️ [GRS] Banana模型有参考图，降级为GPT模型")
                return self.generate(prompt, "sora-image", size, reference_urls, save_path, is_storyboard)
            
            payload = {
                "model": model,
                "prompt": prompt,
                "aspectRatio": size,
                "imageSize": "2K",
                "webHook": "-1",
                "shutProgress": False
            }
            endpoint = f"{self.host}/v1/draw/nano-banana"
        
        else:
            raise ValueError(f"不支持的模型: {model}")
        
        # 提交任务
        print(f"📤 [GRS] 提交任务到: {endpoint}")
        response = requests.post(endpoint, json=payload, headers=headers, timeout=30)
        response.raise_for_status()
        
        result = response.json()
        if result.get("code") != 0:
            raise Exception(f"API 错误: {result.get('msg')}")
        
        task_id = result["data"]["id"]
        print(f"✅ [GRS] 任务ID: {task_id}")
        
        # 轮询结果
        data = self._poll_result(task_id)
        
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
            save_path = f"temp_{uuid.uuid4().hex[:8]}.png"
        
        print(f"📥 [GRS] 下载图片: {image_url}")
        return download_image(image_url, save_path)
    
    def _poll_result(self, task_id):
        """轮询任务结果"""
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}"
        }
        
        start_time = time.time()
        last_progress = -1
        
        while True:
            if time.time() - start_time > TIMEOUT:
                raise TimeoutError(f"生成超时（{TIMEOUT}秒）")
            
            response = requests.post(
                f"{self.host}/v1/draw/result",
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
            
            # 进度回调
            if progress != last_progress:
                print(f"⏳ [GRS] 进度: {progress}%")
                if self.progress_callback:
                    self.progress_callback(progress)
                last_progress = progress
            
            if status == "succeeded":
                print(f"✅ [GRS] 生成成功")
                return data
            elif status == "failed":
                error = f"{data.get('failure_reason')}: {data.get('error')}"
                raise Exception(error)
            
            time.sleep(5)


# ==================== 云雾香蕉平台 ====================
class YunwuBananaAPI:
    """云雾平台香蕉图像生成API"""
    
    def __init__(self, api_key=None, progress_callback=None):
        self.api_key = api_key or YUNWU_xj_API_KEY
        self.host = YUNWU_HOST
        self.progress_callback = progress_callback
        print(f"📍 [云雾香蕉] 初始化完成")
    
    def generate(self, prompt, model="nano-banana", size="1:1", reference_urls=None, save_path=None, **kwargs):
        """生成图片（仅支持香蕉模型）"""
        
        if "banana" not in model:
            raise ValueError(f"云雾香蕉仅支持 nano-banana 模型")
        
        print(f"\n🎨 [云雾香蕉] 开始生成")
        print(f"   提示词: {prompt[:100]}...")
        print(f"   参考图: {len(reference_urls) if reference_urls else 0} 张")
        
        # 判断是文生图还是图生图
        if reference_urls:
            return self._banana_edit(prompt, reference_urls, save_path)
        else:
            return self._banana_create(prompt, save_path)
    
    def _banana_create(self, prompt, save_path):
        """香蕉文生图"""
        headers = {"Content-Type": "application/json"}
        
        payload = {
            "prompt": prompt,
            "num_images": 1
        }
        
        print(f"📤 [云雾香蕉] 提交文生图任务")
        
        response = requests.post(
            f"{self.host}/fal-ai/nano-banana",
            json=payload,
            headers=headers,
            timeout=200
        )
        
        # ✅ 添加详细错误信息
        if response.status_code == 401:
            raise Exception(f"云雾香蕉API Key无效或过期，请检查 YUNWU_xj_API_KEY 配置")
        
        response.raise_for_status()
        
        result = response.json()
        request_id = result["request_id"]
        
        print(f"✅ [云雾香蕉] 任务ID: {request_id}")
        
        # 轮询结果
        return self._poll_result("nano-banana", request_id, save_path)
    
    def _banana_edit(self, prompt, image_urls, save_path):
        """香蕉图生图（直接使用URL，不用base64）"""
        headers = {"Content-Type": "application/json"}
        
        # ✅ 直接使用传入的URL（已经是中转服务器URL）
        payload = {
            "prompt": prompt,
            "image_urls": image_urls,  # ✅ 直接使用URL
            "num_images": 1
        }
        
        print(f"📤 [云雾香蕉] 提交图生图任务")
        for i, url in enumerate(image_urls):
            print(f"   参考图 {i+1}: {url[:80]}...")
        
        response = requests.post(
            f"{self.host}/fal-ai/nano-banana/edit",
            json=payload,
            headers=headers,
            timeout=60
        )
        
        # 添加详细错误信息
        if response.status_code == 401:
            raise Exception(f"云雾香蕉API Key无效或过期，请检查 YUNWU_xj_API_KEY 配置")
        
        response.raise_for_status()
        
        result = response.json()
        request_id = result["request_id"]
        
        print(f"✅ [云雾香蕉] 任务ID: {request_id}")
        
        # 轮询结果
        return self._poll_result("nano-banana", request_id, save_path)
    
    def _poll_result(self, model_name, request_id, save_path):
        """轮询任务结果"""
        response_url = f"{self.host}/fal-ai/{model_name}/requests/{request_id}"
        
        print(f"⏳ [云雾香蕉] 开始轮询")
        
        start_time = time.time()
        last_status = None
        
        while True:
            elapsed = time.time() - start_time
            if elapsed > TIMEOUT:
                raise TimeoutError(f"生成超时（{TIMEOUT}秒）")
            
            response = requests.get(response_url, timeout=10)
            response.raise_for_status()
            
            result = response.json()
            
            # 检查状态
            status = result.get("status", "IN_QUEUE")
            
            if status != last_status:
                print(f"⏳ [云雾香蕉] 状态: {status} (已等待 {int(elapsed)}秒)")
                last_status = status
            
            # 检查是否完成
            images = result.get("images")
            if images and len(images) > 0:
                image_url = images[0]["url"]
                print(f"✅ [云雾香蕉] 生成完成")
                print(f"📥 [云雾香蕉] 下载图片: {image_url}")
                return download_image(image_url, save_path)
            
            # 检查是否失败
            if status in ["FAILED", "CANCELLED"]:
                error = result.get("error", "未知错误")
                raise Exception(f"生成失败: {error}")
            
            time.sleep(5)


# ==================== 云雾MJ平台 ====================
class YunwuMJAPI:
    """云雾Midjourney图像生成API"""
    
    def __init__(self, api_key=None, progress_callback=None):
        # ✅ 使用MJ专用Key
        self.api_key = api_key or YUNWU_MJ_API_KEY  # 改这里
        self.host = YUNWU_HOST
        self.progress_callback = progress_callback
        print(f"📍 [云雾MJ] 初始化完成")
    
    def generate(self, prompt, model="midjourney", size=None, reference_images=None, save_path=None, action=None, task_id=None, **kwargs):
        """
        生成图片
        
        Args:
            prompt: 提示词
            model: 模型名称（midjourney/niji）
            reference_images: 参考图片路径列表（本地文件）
            save_path: 保存路径
            action: 动作类型（imagine/blend/describe/upsample/variation等）
            task_id: 任务ID（用于action操作）
        """
        print(f"\n🎨 [云雾MJ] 开始生成")
        print(f"   提示词: {prompt[:100] if prompt else 'N/A'}...")
        print(f"   动作: {action or 'imagine'}")
        print(f"   参考图: {len(reference_images) if reference_images else 0} 张")
        
        # 判断操作类型
        if action == "upsample" or action == "variation":
            return self._action(task_id, action, save_path)
        elif action == "blend":
            return self._blend(reference_images, save_path)
        elif action == "describe":
            return self._describe(reference_images[0], save_path)
        else:
            return self._imagine(prompt, reference_images, save_path)
    
    def _imagine(self, prompt, reference_images, save_path):
        """提交Imagine任务（使用base64，失败时自动压缩重试）"""
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}"
        }
        
        # ✅ 云雾MJ必须用base64
        base64_array = []
        if reference_images:
            print(f"📤 [云雾MJ] 转换参考图为base64...")
            for img_path in reference_images:
                b64 = image_to_base64(img_path)
                base64_array.append(b64)
                file_size = Path(img_path).stat().st_size / 1024  # KB
                print(f"   ✅ 转换成功: {img_path} (大小: {file_size:.1f}KB, base64长度: {len(b64)} 字符)")
        
        payload = {
            "botType": "MID_JOURNEY",
            "prompt": prompt,
            "base64Array": base64_array,
            "notifyHook": "",
            "state": ""
        }
        
        print(f"📤 [云雾MJ] 提交Imagine任务")
        print(f"   Prompt: {prompt}")
        print(f"   Base64图片数量: {len(base64_array)}")
        
        # ✅ 先尝试普通上传
        try:
            response = requests.post(
                f"{self.host}/mj/submit/imagine",
                json=payload,
                headers=headers,
                timeout=120
            )
            
            # 检查是否成功
            if response.status_code == 200:
                result = response.json()
                if result.get("code") == 1:
                    task_id = result["result"]
                    print(f"✅ [云雾MJ] 任务ID: {task_id}")
                    return self._poll_result(task_id, save_path)
            
            # 如果返回400或413（文件太大），尝试压缩
            if response.status_code in [400, 413]:
                print(f"⚠️ [云雾MJ] 上传失败(HTTP {response.status_code})，尝试压缩图片后重试...")
                
                # 压缩图片后重新生成base64
                base64_array_compressed = []
                if reference_images:
                    print(f"📤 [云雾MJ] 压缩图片并重新转换base64...")
                    for img_path in reference_images:
                        compressed_path = compress_image_if_needed(img_path, max_size_kb=800)
                        b64 = image_to_base64(compressed_path)
                        base64_array_compressed.append(b64)
                        print(f"   ✅ 压缩转换成功: {img_path} (base64长度: {len(b64)} 字符)")
                
                # 重新提交
                payload["base64Array"] = base64_array_compressed
                
                response = requests.post(
                    f"{self.host}/mj/submit/imagine",
                    json=payload,
                    headers=headers,
                    timeout=120
                )
            
            # 最终检查
            if response.status_code == 400:
                print(f"❌ [云雾MJ] 400错误详情:")
                try:
                    error_detail = response.json()
                    print(f"   {error_detail}")
                except:
                    print(f"   {response.text}")
                raise Exception(f"提交失败(400): {response.text}")
            
            response.raise_for_status()
            
            result = response.json()
            
            if result.get("code") != 1:
                raise Exception(f"提交失败: {result.get('description')}")
            
            task_id = result["result"]
            print(f"✅ [云雾MJ] 任务ID: {task_id}")
            
            # 轮询结果
            return self._poll_result(task_id, save_path)
            
        except requests.exceptions.Timeout:
            # 超时也尝试压缩
            print(f"⚠️ [云雾MJ] 上传超时，尝试压缩图片后重试...")
            
            base64_array_compressed = []
            if reference_images:
                print(f"📤 [云雾MJ] 压缩图片并重新转换base64...")
                for img_path in reference_images:
                    compressed_path = compress_image_if_needed(img_path, max_size_kb=800)
                    b64 = image_to_base64(compressed_path)
                    base64_array_compressed.append(b64)
                    print(f"   ✅ 压缩转换成功: {img_path} (base64长度: {len(b64)} 字符)")
            
            payload["base64Array"] = base64_array_compressed
            
            response = requests.post(
                f"{self.host}/mj/submit/imagine",
                json=payload,
                headers=headers,
                timeout=120
            )
            response.raise_for_status()
            
            result = response.json()
            
            if result.get("code") != 1:
                raise Exception(f"提交失败: {result.get('description')}")
            
            task_id = result["result"]
            print(f"✅ [云雾MJ] 任务ID: {task_id}")
            
            return self._poll_result(task_id, save_path)
    
    def _blend(self, image_paths, save_path):
        """提交Blend任务（使用base64，失败时自动压缩重试）"""
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}"
        }
        
        # 检查至少需要2张图片
        if len(image_paths) < 2:
            raise ValueError("Blend至少需要2张图片")
        
        # ✅ 云雾MJ必须用base64
        base64_array = []
        print(f"📤 [云雾MJ] 转换图片为base64...")
        for img_path in image_paths:
            b64 = image_to_base64(img_path)
            base64_array.append(b64)
            file_size = Path(img_path).stat().st_size / 1024  # KB
            print(f"   ✅ 转换成功: {img_path} (大小: {file_size:.1f}KB, base64长度: {len(b64)} 字符)")
        
        payload = {
            "botType": "MID_JOURNEY",
            "base64Array": base64_array,
            "dimensions": "SQUARE",
            "notifyHook": "",
            "state": ""
        }
        
        print(f"📤 [云雾MJ] 提交Blend任务（{len(base64_array)}张图片）")
        
        # ✅ 先尝试普通上传
        try:
            response = requests.post(
                f"{self.host}/mj/submit/blend",
                json=payload,
                headers=headers,
                timeout=120
            )
            
            # 检查是否成功
            if response.status_code == 200:
                result = response.json()
                if result.get("code") == 1:
                    task_id = result["result"]
                    print(f"✅ [云雾MJ] 任务ID: {task_id}")
                    return self._poll_result(task_id, save_path)
            
            # 如果返回400或413（文件太大），尝试压缩
            if response.status_code in [400, 413]:
                print(f"⚠️ [云雾MJ] 上传失败(HTTP {response.status_code})，尝试压缩图片后重试...")
                
                # 压缩图片后重新生成base64
                base64_array_compressed = []
                print(f"📤 [云雾MJ] 压缩图片并重新转换base64...")
                for img_path in image_paths:
                    compressed_path = compress_image_if_needed(img_path, max_size_kb=800)
                    b64 = image_to_base64(compressed_path)
                    base64_array_compressed.append(b64)
                    print(f"   ✅ 压缩转换成功: {img_path} (base64长度: {len(b64)} 字符)")
                
                # 重新提交
                payload["base64Array"] = base64_array_compressed
                
                response = requests.post(
                    f"{self.host}/mj/submit/blend",
                    json=payload,
                    headers=headers,
                    timeout=120
                )
            
            # 最终检查
            if response.status_code == 400:
                print(f"❌ [云雾MJ] 400错误详情:")
                try:
                    error_detail = response.json()
                    print(f"   {error_detail}")
                except:
                    print(f"   {response.text}")
                raise Exception(f"提交失败(400): {response.text}")
            
            response.raise_for_status()
            
            result = response.json()
            
            if result.get("code") != 1:
                raise Exception(f"提交失败: {result.get('description')}")
            
            task_id = result["result"]
            print(f"✅ [云雾MJ] 任务ID: {task_id}")
            
            # 轮询结果
            return self._poll_result(task_id, save_path)
            
        except requests.exceptions.Timeout:
            # 超时也尝试压缩
            print(f"⚠️ [云雾MJ] 上传超时，尝试压缩图片后重试...")
            
            base64_array_compressed = []
            print(f"📤 [云雾MJ] 压缩图片并重新转换base64...")
            for img_path in image_paths:
                compressed_path = compress_image_if_needed(img_path, max_size_kb=800)
                b64 = image_to_base64(compressed_path)
                base64_array_compressed.append(b64)
                print(f"   ✅ 压缩转换成功: {img_path} (base64长度: {len(b64)} 字符)")
            
            payload["base64Array"] = base64_array_compressed
            
            response = requests.post(
                f"{self.host}/mj/submit/blend",
                json=payload,
                headers=headers,
                timeout=120
            )
            response.raise_for_status()
            
            result = response.json()
            
            if result.get("code") != 1:
                raise Exception(f"提交失败: {result.get('description')}")
            
            task_id = result["result"]
            print(f"✅ [云雾MJ] 任务ID: {task_id}")
            
            return self._poll_result(task_id, save_path)
    
    def _describe(self, image_path, save_path):
        """提交Describe任务（图生文，失败时自动压缩重试）"""
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}"
        }
        
        # 转换图片为base64
        b64 = image_to_base64(image_path)
        file_size = Path(image_path).stat().st_size / 1024  # KB
        print(f"   ✅ 转换成功: {image_path} (大小: {file_size:.1f}KB)")
        
        payload = {
            "botType": "MID_JOURNEY",
            "base64": b64,
            "notifyHook": "",
            "state": ""
        }
        
        print(f"📤 [云雾MJ] 提交Describe任务")
        
        # ✅ 先尝试普通上传
        try:
            response = requests.post(
                f"{self.host}/mj/submit/describe",
                json=payload,
                headers=headers,
                timeout=120
            )
            
            # 检查是否成功
            if response.status_code == 200:
                result = response.json()
                if result.get("code") == 1:
                    task_id = result["result"]
                    print(f"✅ [云雾MJ] 任务ID: {task_id}")
                    return self._poll_result(task_id, save_path)
            
            # 如果返回400或413，尝试压缩
            if response.status_code in [400, 413]:
                print(f"⚠️ [云雾MJ] 上传失败(HTTP {response.status_code})，尝试压缩图片后重试...")
                
                compressed_path = compress_image_if_needed(image_path, max_size_kb=800)
                b64_compressed = image_to_base64(compressed_path)
                print(f"   ✅ 压缩转换成功")
                
                payload["base64"] = b64_compressed
                
                response = requests.post(
                    f"{self.host}/mj/submit/describe",
                    json=payload,
                    headers=headers,
                    timeout=120
                )
            
            response.raise_for_status()
            
            result = response.json()
            
            if result.get("code") != 1:
                raise Exception(f"提交失败: {result.get('description')}")
            
            task_id = result["result"]
            print(f"✅ [云雾MJ] 任务ID: {task_id}")
            
            return self._poll_result(task_id, save_path)
            
        except requests.exceptions.Timeout:
            print(f"⚠️ [云雾MJ] 上传超时，尝试压缩图片后重试...")
            
            compressed_path = compress_image_if_needed(image_path, max_size_kb=800)
            b64_compressed = image_to_base64(compressed_path)
            
            payload["base64"] = b64_compressed
            
            response = requests.post(
                f"{self.host}/mj/submit/describe",
                json=payload,
                headers=headers,
                timeout=120
            )
            response.raise_for_status()
            
            result = response.json()
            
            if result.get("code") != 1:
                raise Exception(f"提交失败: {result.get('description')}")
            
            task_id = result["result"]
            print(f"✅ [云雾MJ] 任务ID: {task_id}")
            
            return self._poll_result(task_id, save_path)
    
    def _action(self, task_id, action_type, save_path):
        """执行Action动作（Upsample/Variation）"""
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}"
        }
        
        # 先查询原任务获取customId
        task_info = self._get_task(task_id)
        buttons = task_info.get("buttons", [])
        
        # 查找对应按钮
        custom_id = None
        for btn in buttons:
            label = btn.get("label", "")
            if action_type == "upsample" and label.startswith("U"):
                custom_id = btn["customId"]
                break
            elif action_type == "variation" and label.startswith("V"):
                custom_id = btn["customId"]
                break
        
        if not custom_id:
            raise Exception(f"未找到{action_type}按钮")
        
        payload = {
            "chooseSameChannel": True,
            "customId": custom_id,
            "taskId": task_id,
            "notifyHook": "",
            "state": ""
        }
        
        print(f"📤 [云雾MJ] 提交{action_type}动作")
        
        response = requests.post(
            f"{self.host}/mj/submit/action",
            json=payload,
            headers=headers,
            timeout=200
        )
        response.raise_for_status()
        
        result = response.json()
        
        if result.get("code") != 1:
            raise Exception(f"提交失败: {result.get('description')}")
        
        new_task_id = result["result"]
        print(f"✅ [云雾MJ] 新任务ID: {new_task_id}")
        
        # 轮询新任务
        return self._poll_result(new_task_id, save_path)
    
    def _get_task(self, task_id):
        """查询任务状态"""
        headers = {
            "Authorization": f"Bearer {self.api_key}"
        }
        
        response = requests.get(
            f"{self.host}/mj/task/{task_id}/fetch",
            headers=headers,
            timeout=30  # ✅ 改为30秒（原来是10秒）
        )
        response.raise_for_status()
        
        return response.json()
    
    def _poll_result(self, task_id, save_path):
        """轮询任务结果（10秒一次）"""
        print(f"⏳ [云雾MJ] 开始轮询任务: {task_id}")
        
        start_time = time.time()
        last_progress = None
        
        while True:
            elapsed = time.time() - start_time
            if elapsed > TIMEOUT:
                raise TimeoutError(f"生成超时（{TIMEOUT}秒）")
            
            try:
                task_info = self._get_task(task_id)
                
                status = task_info.get("status")
                progress = task_info.get("progress", "0%")
                
                if progress != last_progress:
                    print(f"⏳ [云雾MJ] 进度: {progress} (已等待 {int(elapsed)}秒)")
                    last_progress = progress
                
                # 检查是否完成
                if status == "SUCCESS":
                    image_url = task_info.get("imageUrl")
                    if image_url:
                        print(f"✅ [云雾MJ] 生成完成")
                        print(f"📥 [云雾MJ] 下载图片: {image_url}")
                        return download_image(image_url, save_path)
                    else:
                        raise Exception("未获取到图片URL")
                
                # 检查是否失败
                if status == "FAILURE":
                    fail_reason = task_info.get("failReason", "未知错误")
                    raise Exception(f"生成失败: {fail_reason}")
                
            except Exception as e:
                # 如果不是超时错误，继续轮询
                if "timeout" not in str(e).lower():
                    print(f"⚠️ [云雾MJ] 轮询出错: {e}，继续重试...")
            
            time.sleep(10)  # ✅ 改为10秒轮询一次


# ==================== 统一接口 ====================
class ImageGenerator:
    """统一图像生成器（自动选择平台）"""
    
    def __init__(self, platform="grs", progress_callback=None):
        """
        Args:
            platform: "grs" / "yunwu-banana" / "yunwu-mj"
            progress_callback: 进度回调函数
        """
        self.platform = platform
        
        print(f"\n{'='*60}")
        print(f"🚀 图像生成器初始化")
        print(f"   平台: {platform.upper()}")
        print(f"{'='*60}")
        
        if platform == "grs":
            self.api = GRSImageAPI(progress_callback=progress_callback)
        elif platform == "yunwu-banana":
            self.api = YunwuBananaAPI(progress_callback=progress_callback)
        elif platform == "yunwu-mj":
            self.api = YunwuMJAPI(progress_callback=progress_callback)
        else:
            raise ValueError(f"不支持的平台: {platform}，可选: grs, yunwu-banana, yunwu-mj")
    
    def generate(self, prompt, model="sora-image", size="1:1", reference_urls=None, reference_images=None, save_path=None, is_storyboard=False, **kwargs):
        """
        统一生成接口
        
        Args:
            prompt: 提示词
            model: 模型名称
            size: 尺寸 (1:1, 16:9, 9:16)
            reference_urls: 参考图URL列表（云雾香蕉用）
            reference_images: 参考图本地路径列表（云雾MJ用）
            save_path: 保存路径
            is_storyboard: 是否为分镜图
            **kwargs: 其他平台特定参数
        
        Returns:
            保存的图片路径
        """
        return self.api.generate(
            prompt=prompt,
            model=model,
            size=size,
            reference_urls=reference_urls,
            reference_images=reference_images,
            save_path=save_path,
            is_storyboard=is_storyboard,
            **kwargs
        )


# ==================== 导出 ====================
__all__ = [
    'ImageGenerator',
    'GRSImageAPI',
    'YunwuBananaAPI',
    'YunwuMJAPI',
    'upload_image_to_server',
    'download_image',
    'image_to_base64'
]


# ==================== 测试代码 ====================
if __name__ == "__main__":
    import concurrent.futures
    
    print("🧪 开始测试图像生成API（并发模式）")
    print("="*80)
    
    # 确保test目录存在
    test_dir = Path("test")
    test_dir.mkdir(exist_ok=True)
    
    # ====================================
    # 定义所有测试任务
    # ====================================
    def test_grs_text2img():
        """测试1: GRS文生图"""
        try:
            print("\n[测试1] GRS文生图 - 开始")
            gen = ImageGenerator(platform="grs")
            result = gen.generate(
                prompt="a beautiful sunset over mountains, realistic photo",
                model="sora-image",
                size="16:9",
                save_path="test/grs_text2img.png"
                # ✅ 不传 reference_images 参数
            )
            print(f"✅ [测试1] 成功: {result}")
            return ("测试1: GRS文生图", True, result)
        except Exception as e:
            print(f"❌ [测试1] 失败: {e}")
            import traceback
            traceback.print_exc()
            return ("测试1: GRS文生图", False, str(e))

    def test_grs_img2img():
        """测试2: GRS图生图"""
        try:
            print("\n[测试2] GRS图生图 - 开始")
            ref_url = upload_image_to_server("test/a.png")
            gen = ImageGenerator(platform="grs")
            result = gen.generate(
                prompt="transform this image into a painting style",
                model="sora-image",
                size="1:1",
                reference_urls=[ref_url],  # ✅ 使用 reference_urls
                save_path="test/grs_img2img.png"
            )
            print(f"✅ [测试2] 成功: {result}")
            return ("测试2: GRS图生图", True, result)
        except Exception as e:
            print(f"❌ [测试2] 失败: {e}")
            import traceback
            traceback.print_exc()
            return ("测试2: GRS图生图", False, str(e))
    
    def test_grs_img2img():
        """测试2: GRS图生图"""
        try:
            print("\n[测试2] GRS图生图 - 开始")
            ref_url = upload_image_to_server("test/a.png")
            gen = ImageGenerator(platform="grs")
            result = gen.generate(
                prompt="transform this image into a painting style",
                model="sora-image",
                size="1:1",
                reference_urls=[ref_url],
                save_path="test/grs_img2img.png"
            )
            print(f"✅ [测试2] 成功: {result}")
            return ("测试2: GRS图生图", True, result)
        except Exception as e:
            print(f"❌ [测试2] 失败: {e}")
            import traceback
            traceback.print_exc()
            return ("测试2: GRS图生图", False, str(e))
    
    def test_yunwu_banana_text2img():
        """测试3: 云雾香蕉文生图"""
        try:
            print("\n[测试3] 云雾香蕉文生图 - 开始")
            gen = ImageGenerator(platform="yunwu-banana")
            result = gen.generate(
                prompt="a cute cat playing with yarn, photorealistic",
                model="nano-banana",
                save_path="test/yunwu_banana_text2img.png"
            )
            print(f"✅ [测试3] 成功: {result}")
            return ("测试3: 云雾香蕉文生图", True, result)
        except Exception as e:
            print(f"❌ [测试3] 失败: {e}")
            import traceback
            traceback.print_exc()
            return ("测试3: 云雾香蕉文生图", False, str(e))
    
    def test_yunwu_banana_img2img():
        """测试4: 云雾香蕉图生图"""
        try:
            print("\n[测试4] 云雾香蕉图生图 - 开始")
            ref_url = upload_image_to_server("test/a.png")
            gen = ImageGenerator(platform="yunwu-banana")
            result = gen.generate(
                prompt="make it look like a cartoon",
                model="nano-banana",
                reference_urls=[ref_url],
                save_path="test/yunwu_banana_img2img.png"
            )
            print(f"✅ [测试4] 成功: {result}")
            return ("测试4: 云雾香蕉图生图", True, result)
        except Exception as e:
            print(f"❌ [测试4] 失败: {e}")
            import traceback
            traceback.print_exc()
            return ("测试4: 云雾香蕉图生图", False, str(e))
    
    def test_yunwu_mj_imagine():
        """测试5: 云雾MJ文生图"""
        try:
            print("\n[测试5] 云雾MJ文生图 - 开始")
            gen = ImageGenerator(platform="yunwu-mj")
            result = gen.generate(
                prompt="a majestic dragon flying over a medieval castle --v 6.1",
                model="midjourney",
                save_path="test/yunwu_mj_imagine.png"
            )
            print(f"✅ [测试5] 成功: {result}")
            return ("测试5: 云雾MJ文生图", True, result)
        except Exception as e:
            print(f"❌ [测试5] 失败: {e}")
            import traceback
            traceback.print_exc()
            return ("测试5: 云雾MJ文生图", False, str(e))
    
    def test_yunwu_mj_img2img():
        """测试6: 云雾MJ图生图"""
        try:
            print("\n[测试6] 云雾MJ图生图 - 开始")
            gen = ImageGenerator(platform="yunwu-mj")
            result = gen.generate(
                prompt="fantasy landscape with mountains and rivers --v 6.1",
                model="midjourney",
                reference_images=["test/a.png"],
                save_path="test/yunwu_mj_img2img.png"
            )
            print(f"✅ [测试6] 成功: {result}")
            return ("测试6: 云雾MJ图生图", True, result)
        except Exception as e:
            print(f"❌ [测试6] 失败: {e}")
            import traceback
            traceback.print_exc()
            return ("测试6: 云雾MJ图生图", False, str(e))
    
    def test_yunwu_mj_blend():
        """测试7: 云雾MJ混合图片"""
        try:
            print("\n[测试7] 云雾MJ混合 - 开始")
            
            # ✅ 使用test/a.png和test/b.png
            if not Path("test/a.png").exists() or not Path("test/b.png").exists():
                print("⚠️ [测试7] 跳过：需要test/a.png和test/b.png")
                return ("测试7: 云雾MJ混合", False, "缺少测试图片")
            
            gen = ImageGenerator(platform="yunwu-mj")
            result = gen.generate(
                prompt="",
                model="midjourney",
                reference_images=["test/a.png", "test/b.png"],  # ✅ 使用两张不同的图片
                action="blend",
                save_path="test/yunwu_mj_blend.png"
            )
            print(f"✅ [测试7] 成功: {result}")
            return ("测试7: 云雾MJ混合", True, result)
        except Exception as e:
            print(f"❌ [测试7] 失败: {e}")
            import traceback
            traceback.print_exc()
            return ("测试7: 云雾MJ混合", False, str(e))
    
    # ====================================
    # 并发执行所有测试
    # ====================================
    test_functions = [
        test_grs_text2img,
        test_grs_img2img,
        test_yunwu_banana_text2img,
        test_yunwu_banana_img2img,
        test_yunwu_mj_imagine,
        test_yunwu_mj_img2img,
        test_yunwu_mj_blend
    ]
    
    print(f"\n🚀 并发执行 {len(test_functions)} 个测试任务...")
    print("="*80)
    
    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
        # 提交所有任务
        futures = {executor.submit(func): func.__doc__ for func in test_functions}
        
        # 等待完成
        for future in concurrent.futures.as_completed(futures):
            test_name, success, message = future.result()
            results.append((test_name, success, message))
    
    # ====================================
    # 汇总结果
    # ====================================
    print("\n" + "="*80)
    print("📊 测试结果汇总")
    print("="*80)
    
    success_count = 0
    fail_count = 0
    
    for test_name, success, message in results:
        if success:
            print(f"✅ {test_name}")
            print(f"   ➜ {message}")
            success_count += 1
        else:
            print(f"❌ {test_name}")
            print(f"   ➜ {message}")
            fail_count += 1
        print()
    
    print("="*80)
    print(f"🎉 测试完成: {success_count} 成功, {fail_count} 失败")
    print("="*80)
    
    print("\n生成的文件:")
    for file in sorted(test_dir.glob("*.png")):
        file_size = file.stat().st_size / 1024  # KB
        print(f"  📄 {file.name} ({file_size:.1f} KB)")