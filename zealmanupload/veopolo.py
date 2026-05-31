import os
import re
import time
from datetime import datetime
import subprocess
import tempfile

import requests
import streamlit as st
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

# 禁用代理
os.environ['NO_PROXY'] = '*'
os.environ['no_proxy'] = '*'

BASE_URL = "https://poloai.top"
IMAGE_UPLOAD_SERVER = "http://43.143.145.118"
COMFY_URL = "https://uu788958-76956e56c524.westd.seetacloud.com:8443"

st.set_page_config(page_title="Veo视频生成", page_icon="🎬", layout="wide")

# 配置 Session
session = requests.Session()
session.trust_env = False
session.proxies = {'http': None, 'https': None}
retries = Retry(total=3, backoff_factor=1.2, status_forcelist=[429, 500, 502, 503, 504])
session.mount("https://", HTTPAdapter(max_retries=retries))
session.mount("http://", HTTPAdapter(max_retries=retries))

# 初始化状态
if "api_key" not in st.session_state:
    st.session_state.api_key = ""
if "videos" not in st.session_state:
    st.session_state.videos = []


def upload_image(file):
    """上传图片到服务器"""
    files = {"image": (file.name, file.getvalue(), file.type)}
    r = session.post(f"{IMAGE_UPLOAD_SERVER}/upload/image", files=files, timeout=90)
    return r.json().get("url")


def upload_image_bytes(image_bytes, filename):
    """上传图片字节到服务器"""
    files = {"image": (filename, image_bytes, "image/png")}
    r = session.post(f"{IMAGE_UPLOAD_SERVER}/upload/image", files=files, timeout=90)
    return r.json().get("url")


def create_video(prompt, model, size, images=None, is_frame_mode=False):
    """创建视频生成任务"""
    # ← 关键：添加这个逻辑
    if is_frame_mode and "-fl" not in model:
        model = f"{model}-fl"
    
    content = [{"type": "text", "text": prompt}]
    for img_url in (images or []):
        content.append({"type": "image_url", "image_url": {"url": img_url}})
    
    payload = {
        "model": model,
        "stream": False,
        "size": size,
        "messages": [{"role": "user", "content": content}]
    }
    
    headers = {
        "Authorization": st.session_state.api_key,
        "Content-Type": "application/json",
        "Accept": "application/json"
    }
    
    r = session.post(f"{BASE_URL}/v1/chat/completions", headers=headers, json=payload, timeout=300)
    return r.json()


def extract_info(resp):
    """提取任务ID和视频URL"""
    try:
        content = resp["choices"][0]["message"]["content"]
        task_id = re.search(r"[A-Za-z0-9._-]+:[A-Za-z0-9_-]+", content)
        video_url = re.search(r"https?://[^\s\)\]]+?\.mp4", content)
        return task_id.group(0) if task_id else None, video_url.group(0) if video_url else None
    except:
        return None, None


def get_status(task_id):
    """查询任务状态"""
    headers = {"Authorization": st.session_state.api_key, "Accept": "application/json"}
    r = session.get(f"{BASE_URL}/v1/videos/{task_id}", headers=headers, timeout=30)
    return r.json()


def wait_for_video(task_id, max_wait=300):
    """等待视频生成完成"""
    start_time = time.time()
    while time.time() - start_time < max_wait:
        data = get_status(task_id)
        status = data.get("status")
        
        if status == "completed":
            return data.get("video_url")
        elif status == "failed":
            return None
        
        time.sleep(5)
    
    return None


def upscale_video_comfy(video_url, scale=2):
    """ComfyUI视频放大"""
    try:
        # 下载视频
        video_response = session.get(video_url, timeout=120)
        video_data = video_response.content
        
        payload = {
            "workflow_id": "fda",
            "input_values": {
                "2:value": scale,
                "4:retry_times": 3,
                "10:seed": int(time.time() * 1000) % (2**32),
                "10:tile_size": 256,
                "10:tile_overlap": 24,
                "10:sparse_ratio": 2,
                "10:kv_ratio": 3,
                "10:local_range": 11,
                "12:model": "FlashVSR-v1.1",
                "12:mode": "tiny",
                "12:alt_vae": "none",
                "12:precision": "bf16",
                "12:device": "auto",
                "12:attention_mode": "sparse_sage_attention",
                "14:loop_count": 0,
                "14:format": "video/h264-mp4",
                "14:pix_fmt": "yuv420p",
                "14:crf": 19,
                "15:video": video_data.hex(),
                "15:force_rate": 0,
                "15:custom_width": 0,
                "15:custom_height": 0,
                "15:frame_load_cap": 0,
                "15:skip_first_frames": 0,
                "15:select_every_nth": 1,
                "15:format": "AnimateDiff"
            }
        }
        
        response = session.post(f"{COMFY_URL}/api/workflow/generate", json=payload, timeout=600)
        result = response.json()
        
        if "video_url" in result:
            return result["video_url"]
        
        return None
        
    except Exception as e:
        st.error(f"视频放大失败: {e}")
        return None


def upscale_image_comfy(image_data, scale=2):
    """ComfyUI图像放大"""
    try:
        payload = {
            "workflow_id": "24.SeedVR2+ttp高清放大",
            "input_values": {
                "15:image": image_data.hex() if isinstance(image_data, bytes) else image_data,
                "103:value": scale,
                "108:seed": int(time.time() * 1000) % (2**32),
                "108:batch_size": 1,
                "108:color_correction": "lab",
                "108:temporal_overlap": 0,
                "108:prepend_frames": 0,
                "108:input_noise_scale": 0,
                "108:latent_noise_scale": 0,
                "108:offload_device": "cpu",
                "109:device": "cuda:0",
                "109:blocks_to_swap": 36,
                "109:offload_device": "cpu",
                "109:attention_mode": "sdpa",
                "110:device": "cuda:0",
                "110:encode_tile_size": 1024,
                "110:encode_tile_overlap": 128,
                "110:decode_tile_size": 1024,
                "110:decode_tile_overlap": 128,
                "110:tile_debug": "false",
                "110:offload_device": "cpu",
                "112:expression": "a*1024",
                "114:aspect_ratio": "original",
                "114:proportional_width": 1,
                "114:proportional_height": 1,
                "114:fit": "fill",
                "114:method": "lanczos",
                "114:round_to_multiple": "None",
                "114:scale_to_side": "longest",
                "114:background_color": "#000000",
                "115:width_factor": 2,
                "115:height_factor": 2,
                "115:overlap_rate": 0.1,
                "117:aspect_ratio": "original",
                "117:proportional_width": 1,
                "117:proportional_height": 1,
                "117:fit": "fill",
                "117:method": "lanczos",
                "117:round_to_multiple": "16",
                "117:scale_to_side": "None",
                "117:scale_to_length": 1024,
                "117:background_color": "#000000",
                "119:side": "Shortest",
                "122:padding": 128
            }
        }
        
        response = session.post(f"{COMFY_URL}/api/workflow/generate", json=payload, timeout=600)
        result = response.json()
        
        if "image_data" in result:
            return result["image_data"]
        
        return None
        
    except Exception as e:
        st.error(f"图像放大失败: {e}")
        return None


def extract_last_frame(video_url):
    """使用ffmpeg提取视频最后一帧"""
    try:
        # 下载视频到临时文件
        video_response = session.get(video_url, timeout=120)
        
        with tempfile.NamedTemporaryFile(suffix='.mp4', delete=False) as video_file:
            video_file.write(video_response.content)
            video_path = video_file.name
        
        # 输出图片路径
        output_path = tempfile.mktemp(suffix='.png')
        
        # 使用ffmpeg提取最后一帧
        cmd = [
            'ffmpeg',
            '-sseof', '-1',
            '-i', video_path,
            '-update', '1',
            '-frames:v', '1',
            output_path,
            '-y'
        ]
        
        subprocess.run(cmd, capture_output=True, check=True)
        
        # 读取图片
        with open(output_path, 'rb') as f:
            frame_data = f.read()
        
        # 清理临时文件
        os.remove(video_path)
        os.remove(output_path)
        
        return frame_data
        
    except Exception as e:
        st.error(f"提取最后一帧失败: {e}")
        if 'video_path' in locals() and os.path.exists(video_path):
            os.remove(video_path)
        if 'output_path' in locals() and os.path.exists(output_path):
            os.remove(output_path)
        return None


def concatenate_videos(video_urls):
    """使用ffmpeg拼接多个视频"""
    try:
        # 下载所有视频到临时文件
        temp_files = []
        for i, url in enumerate(video_urls):
            response = session.get(url, timeout=120)
            temp_file = tempfile.NamedTemporaryFile(suffix=f'_{i}.mp4', delete=False)
            temp_file.write(response.content)
            temp_file.close()
            temp_files.append(temp_file.name)
        
        # 创建文件列表
        list_file = tempfile.NamedTemporaryFile(mode='w', suffix='.txt', delete=False)
        for temp_file in temp_files:
            list_file.write(f"file '{temp_file}'\n")
        list_file.close()
        
        # 输出文件
        output_file = tempfile.mktemp(suffix='.mp4')
        
        # 使用ffmpeg拼接
        cmd = [
            'ffmpeg',
            '-f', 'concat',
            '-safe', '0',
            '-i', list_file.name,
            '-c', 'copy',
            output_file,
            '-y'
        ]
        
        subprocess.run(cmd, capture_output=True, check=True)
        
        # 读取拼接后的视频
        with open(output_file, 'rb') as f:
            final_video = f.read()
        
        # 清理临时文件
        for temp_file in temp_files:
            os.remove(temp_file)
        os.remove(list_file.name)
        os.remove(output_file)
        
        return final_video
        
    except Exception as e:
        st.error(f"视频拼接失败: {e}")
        for temp_file in temp_files:
            if os.path.exists(temp_file):
                os.remove(temp_file)
        if 'list_file' in locals() and os.path.exists(list_file.name):
            os.remove(list_file.name)
        if 'output_file' in locals() and os.path.exists(output_file):
            os.remove(output_file)
        return None


def add_task(prompt, model, size, video_path):
    """添加任务到列表"""
    now = datetime.now().strftime("%H:%M:%S")
    
    st.session_state.videos.insert(0, {
        "title": f"数字人视频 | {now}",
        "model": model,
        "size": size,
        "prompt": prompt,
        "task_id": None,
        "video_url": video_path,
        "status": "completed",
        "last_update": time.time()
    })


# ==================== UI ====================

st.title("🎬 Veo 数字人视频生成")

# 侧边栏配置
with st.sidebar:
    st.session_state.api_key = st.text_input("API KEY", st.session_state.api_key, type="password")
    
    st.markdown("---")
    
    # 模型选择
    model = st.selectbox(
        "选择模型",
        ["veo_3_1", "veo_3_1-4K", "veo_3_1-fast", "veo_3_1-components"]
    )
    
    # 尺寸选择
    size = st.selectbox("视频尺寸", ["720x1280", "1280x720"])
    
    st.caption(f"✨ 当前模型: `{model}`")
    st.caption(f"📐 尺寸: `{size}`")

# 主界面
st.subheader("🎭 数字人视频生成")
st.info("💡 使用 | 符号分隔多段提示词，系统会自动生成连续的数字人视频")

with st.form("gen_form"):
    # 上传数字人图片
    digital_human_img = st.file_uploader("上传数字人图片（必选）", 
                                         type=["png", "jpg", "jpeg", "webp"])
    if digital_human_img:
        st.image(digital_human_img, width=300)
    
    # 多段提示词
    prompt = st.text_area("提示词（使用 | 分隔多段）", 
                         height=120, 
                         placeholder="第一段动作描述|第二段动作描述|第三段动作描述...")
    
    submit = st.form_submit_button("🎬 生成数字人视频", type="primary", use_container_width=True)
    
    # 提交处理
    if submit:
        if not st.session_state.api_key:
            st.error("❌ 请填写 API KEY")
        elif not prompt.strip():
            st.error("❌ 请输入提示词")
        elif not digital_human_img:
            st.error("❌ 请上传数字人图片")
        else:
            # 分割提示词
            prompts = [p.strip() for p in prompt.split("|") if p.strip()]
            
            st.info(f"📝 检测到 {len(prompts)} 段提示词，开始生成...")
            
            progress_bar = st.progress(0)
            status_text = st.empty()
            
            try:
                # 上传初始图片
                current_img_url = upload_image(digital_human_img)
                
                all_video_urls = []
                
                for i, seg_prompt in enumerate(prompts):
                    status_text.text(f"🎬 正在处理第 {i+1}/{len(prompts)} 段...")
                    progress_bar.progress((i) / len(prompts))
                    
                    # 1. 生成视频（参考图模式，不是帧模式）
                    st.info(f"▶️ 第{i+1}段: 生成视频...")
                    resp = create_video(seg_prompt, model, size, [current_img_url], is_frame_mode=False)
                    
                    # 调试：显示API返回
                    if "error" in resp:
                        st.error(f"❌ 第{i+1}段生成失败: {resp['error'].get('message', str(resp['error']))}")
                        st.json(resp)  # 显示完整错误
                        break
                    
                    task_id, video_url = extract_info(resp)
                    
                    if not task_id:
                        st.error(f"❌ 第{i+1}段任务创建失败")
                        st.write("**API返回内容：**")
                        st.json(resp)  # 显示返回内容用于调试
                        break
                    
                    # 等待视频完成
                    st.info(f"⏳ 等待第{i+1}段视频生成完成...")
                    video_url = wait_for_video(task_id, max_wait=300)
                    
                    if not video_url:
                        st.error(f"❌ 第{i+1}段视频生成超时或失败")
                        break
                    
                    # 2. 视频放大
                    st.info(f"🔍 第{i+1}段: 视频放大中...")
                    upscaled_video_url = upscale_video_comfy(video_url, scale=2)
                    
                    if not upscaled_video_url:
                        st.warning(f"⚠️ 第{i+1}段视频放大失败，使用原视频")
                        upscaled_video_url = video_url
                    
                    all_video_urls.append(upscaled_video_url)
                    
                    # 3. 如果不是最后一段，提取最后一帧并放大
                    if i < len(prompts) - 1:
                        st.info(f"🖼️ 提取第{i+1}段最后一帧...")
                        last_frame = extract_last_frame(upscaled_video_url)
                        
                        if last_frame:
                            # 图像放大
                            st.info(f"🔍 最后一帧放大中...")
                            upscaled_frame = upscale_image_comfy(last_frame, scale=2)
                            
                            if upscaled_frame:
                                # 上传放大后的图片
                                current_img_url = upload_image_bytes(upscaled_frame, f"frame_{i}.png")
                                st.success(f"✅ 第{i+1}段完成，已提取并放大最后一帧用于下一段")
                            else:
                                st.warning(f"⚠️ 帧放大失败，使用原帧")
                                current_img_url = upload_image_bytes(last_frame, f"frame_{i}.png")
                        else:
                            st.warning(f"⚠️ 最后一帧提取失败，使用原图继续")
                
                progress_bar.progress(1.0)
                
                # 4. 拼接所有视频
                if len(all_video_urls) == len(prompts):
                    st.info("🎞️ 拼接所有视频片段...")
                    final_video = concatenate_videos(all_video_urls)
                    
                    if final_video:
                        # 保存到临时文件
                        with tempfile.NamedTemporaryFile(suffix='.mp4', delete=False) as f:
                            f.write(final_video)
                            final_path = f.name
                        
                        st.success("✅ 数字人视频生成完成！")
                        st.video(final_path)
                        
                        # 添加到任务列表
                        add_task(prompt, model, size, final_path)
                        
                        # 下载按钮
                        st.download_button(
                            label="⬇️ 下载完整视频",
                            data=final_video,
                            file_name=f"digital_human_{int(time.time())}.mp4",
                            mime="video/mp4"
                        )
                    else:
                        st.error("❌ 视频拼接失败")
                else:
                    st.error("❌ 部分片段生成失败，无法拼接")
                    
            except Exception as e:
                st.error(f"❌ 错误: {e}")
                import traceback
                st.code(traceback.format_exc())

# 任务列表
st.markdown("---")
st.subheader("📹 任务列表")

if st.session_state.videos:
    col1, col2 = st.columns([3, 1])
    with col2:
        if st.button("🔄 刷新全部", use_container_width=True):
            for v in st.session_state.videos:
                if v["task_id"] and v["status"] != "completed":
                    data = get_status(v["task_id"])
                    v["status"] = data.get("status", v["status"])
                    v["video_url"] = data.get("video_url", v["video_url"])
            st.rerun()
    
    for i, v in enumerate(st.session_state.videos):
        with st.expander(v["title"], expanded=(i == 0)):
            col1, col2 = st.columns([3, 1])
            
            with col1:
                st.caption(f"🎯 模型: `{v['model']}` | 📐 尺寸: `{v['size']}`")
                st.write(f"💬 **提示词**: {v['prompt']}")
                
                # 状态显示
                status = v['status']
                if status == "completed":
                    st.success("✅ 已完成")
                elif status == "failed":
                    st.error("❌ 失败")
                else:
                    st.info(f"⏳ {status}")
            
            with col2:
                if v["task_id"] and status != "completed":
                    if st.button("🔄", key=f"r{i}", use_container_width=True):
                        data = get_status(v["task_id"])
                        v["status"] = data.get("status")
                        v["video_url"] = data.get("video_url")
                        st.rerun()
            
            # 视频显示
            if v["video_url"]:
                st.video(v["video_url"])
                if v["video_url"].startswith("http"):
                    st.markdown(f"[⬇️ 下载视频]({v['video_url']})")
else:
    st.info("暂无任务，请在上方创建")