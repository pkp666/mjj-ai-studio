import streamlit as st
import requests
import time
from pathlib import Path

# ==================== 配置 ====================
API_KEY = ""  # 替换为你的 API Key
API_BASE = "https://yunwu.ai/v1/video"
IMAGE_UPLOAD_SERVER = "http://43.143.145.118:8085"  # 替换为你的图片服务器地址

# ==================== 工具函数 ====================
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
            return url
        else:
            raise Exception(f"上传失败: HTTP {response.status_code}")
    except Exception as e:
        raise Exception(f"图片上传失败: {e}")

def create_video(prompt, aspect_ratio, images=None):
    """创建视频任务"""
    headers = {
        'Accept': 'application/json',
        'Authorization': f'Bearer {API_KEY}',
        'Content-Type': 'application/json'
    }
    
    payload = {
        "model": "grok-video-3",
        "prompt": prompt,
        "aspect_ratio": aspect_ratio,
        "size": "720P"
    }
    
    if images:
        payload["images"] = images
    
    response = requests.post(f"{API_BASE}/create", json=payload, headers=headers)
    
    if response.status_code == 200:
        return response.json()
    else:
        raise Exception(f"创建失败: {response.text}")

def query_video(task_id):
    """查询视频任务状态"""
    headers = {
        'Accept': 'application/json',
        'Authorization': f'Bearer {API_KEY}',
        'Content-Type': 'application/json'
    }
    
    response = requests.get(f"{API_BASE}/query", params={"id": task_id}, headers=headers)
    
    if response.status_code == 200:
        return response.json()
    else:
        raise Exception(f"查询失败: {response.text}")

# ==================== Streamlit UI ====================
st.set_page_config(page_title="Grok 视频生成", page_icon="🎬", layout="centered")

st.title("🎬 Grok 视频生成")

# 选择生成模式
mode = st.radio("选择生成模式", ["文生视频", "图生视频"], horizontal=True)

# 输入提示词
prompt = st.text_area("输入提示词", placeholder="例如: 小猫在吃鱼 --mode=custom", height=100)

# 选择宽高比
aspect_ratio = st.selectbox("选择宽高比", ["3:2", "2:3", "1:1"])

# 图生视频模式
image_url = None
if mode == "图生视频":
    uploaded_file = st.file_uploader("上传图片", type=["png", "jpg", "jpeg", "gif", "webp"])
    
    if uploaded_file:
        # 【仅修改这部分】使用Path拼接当前目录临时文件，替代/tmp硬编码路径
        temp_path = Path(__file__).parent / uploaded_file.name  # 临时文件保存在脚本同目录
        with open(temp_path, "wb") as f:
            f.write(uploaded_file.getbuffer())
        
        st.image(uploaded_file, caption="上传的图片", width=700)
        
        # 上传到服务器
        with st.spinner("正在上传图片..."):
            try:
                image_url = upload_image_to_server(str(temp_path))  # 转字符串传入上传函数
                st.success(f"✅ 图片已上传")
            except Exception as e:
                st.error(f"❌ {e}")
# 生成按钮
if st.button("🎥 生成视频", type="primary", use_container_width=True):
    if not prompt:
        st.error("请输入提示词")
    elif mode == "图生视频" and not image_url:
        st.error("请先上传图片")
    else:
        try:
            # 创建任务
            with st.spinner("正在创建视频任务..."):
                images = [image_url] if mode == "图生视频" else None
                result = create_video(prompt, aspect_ratio, images)
                task_id = result.get("id")
                st.success(f"✅ 任务已创建: {task_id}")
            
            # 轮询查询状态
            progress_bar = st.progress(0)
            status_text = st.empty()
            
            max_attempts = 60  # 最多查询60次
            for i in range(max_attempts):
                time.sleep(5)  # 每5秒查询一次
                
                query_result = query_video(task_id)
                status = query_result.get("status")
                
                status_text.text(f"状态: {status}")
                progress_bar.progress((i + 1) / max_attempts)
                
                if status == "completed":
                    video_url = query_result.get("video_url")
                    enhanced_prompt = query_result.get("enhanced_prompt", "")
                    
                    st.success("🎉 视频生成完成!")
                    
                    if enhanced_prompt:
                        with st.expander("查看优化后的提示词"):
                            st.text(enhanced_prompt)
                    
                    # 显示视频
                    st.video(video_url)
                    st.markdown(f"[下载视频]({video_url})")
                    break
                elif status == "failed":
                    st.error("❌ 视频生成失败")
                    break
            else:
                st.warning("⏰ 查询超时，请稍后手动查询")
                
        except Exception as e:
            st.error(f"❌ 错误: {e}")

# 底部说明
st.markdown("---")
st.caption("💡 提示: 视频生成可能需要几分钟时间，请耐心等待")