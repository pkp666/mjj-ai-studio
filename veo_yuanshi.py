import os
import re
import time
from datetime import datetime

import requests
import streamlit as st
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

os.environ['NO_PROXY'] = '*'
os.environ['no_proxy'] = '*'

BASE_URL = "https://poloai.top"
IMAGE_UPLOAD_SERVER = "http://43.143.145.118:8085"

st.set_page_config(page_title="Veo视频生成", page_icon="🎬", layout="wide")

session = requests.Session()
session.trust_env = False
session.proxies = {'http': None, 'https': None}
retries = Retry(total=3, backoff_factor=1.2, status_forcelist=[429, 500, 502, 503, 504])
session.mount("https://", HTTPAdapter(max_retries=retries))
session.mount("http://", HTTPAdapter(max_retries=retries))

if "api_key" not in st.session_state:
    st.session_state.api_key = ""
if "videos" not in st.session_state:
    st.session_state.videos = []


def upload_image(file):
    files = {"image": (file.name, file.getvalue(), file.type)}
    r = session.post(f"{IMAGE_UPLOAD_SERVER}/upload/image", files=files, timeout=90)
    return r.json().get("url")


def create_video(prompt, model, size, images=None):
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
    try:
        content = resp["choices"][0]["message"]["content"]
        task_id = re.search(r"[A-Za-z0-9._-]+:[A-Za-z0-9_-]+", content)
        video_url = re.search(r"https?://[^\s\)\]]+?\.mp4", content)
        if not task_id and video_url:
            return "completed:direct", video_url.group(0)
        return task_id.group(0) if task_id else None, video_url.group(0) if video_url else None
    except:
        return None, None


def get_status(task_id):
    headers = {"Authorization": st.session_state.api_key, "Accept": "application/json"}
    r = session.get(f"{BASE_URL}/v1/videos/{task_id}", headers=headers, timeout=30)
    return r.json()


def wait_for_video(task_id, max_wait=300):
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


# ==================== UI ====================

st.title("🎬 Veo 视频生成")

with st.sidebar:
    st.session_state.api_key = st.text_input("API KEY", st.session_state.api_key, type="password")
    st.markdown("---")
    model = st.selectbox("选择模型", ["veo_3_1", "veo_3_1-4K", "veo_3_1-fast", "veo_3_1-components"])
    size = st.selectbox("视频尺寸", ["720x1280", "1280x720"])
    st.caption(f"✨ 当前模型: `{model}`")
    st.caption(f"📐 尺寸: `{size}`")

with st.form("gen_form"):
    ref_img = st.file_uploader("上传参考图片（可选）", type=["png", "jpg", "jpeg", "webp"])
    if ref_img:
        st.image(ref_img, width=300)

    prompt = st.text_area("提示词", height=120, placeholder="描述你想生成的视频内容...")

    submit = st.form_submit_button("🎬 生成视频", type="primary", use_container_width=True)

    if submit:
        if not st.session_state.api_key:
            st.error("❌ 请填写 API KEY")
        elif not prompt.strip():
            st.error("❌ 请输入提示词")
        else:
            try:
                images = []
                if ref_img:
                    with st.spinner("上传图片..."):
                        img_url = upload_image(ref_img)
                        if img_url:
                            images = [img_url]

                with st.spinner("提交生成任务..."):
                    resp = create_video(prompt, model, size, images)

                if "error" in resp:
                    st.error(f"❌ 生成失败: {resp['error'].get('message', str(resp['error']))}")
                else:
                    task_id, video_url = extract_info(resp)

                    if video_url:
                        st.success("✅ 视频生成完成！")
                    elif task_id:
                        with st.spinner("等待视频生成完成..."):
                            video_url = wait_for_video(task_id, max_wait=300)
                        if video_url:
                            st.success("✅ 视频生成完成！")
                        else:
                            st.error("❌ 视频生成超时或失败")
                    else:
                        st.error("❌ 任务创建失败")
                        st.json(resp)

                    if video_url:
                        st.video(video_url)

                        video_data = session.get(video_url, timeout=120).content
                        st.download_button(
                            label="⬇️ 下载视频",
                            data=video_data,
                            file_name=f"veo_{int(time.time())}.mp4",
                            mime="video/mp4"
                        )

                        now = datetime.now().strftime("%H:%M:%S")
                        st.session_state.videos.insert(0, {
                            "title": f"视频 | {now}",
                            "model": model,
                            "size": size,
                            "prompt": prompt,
                            "video_url": video_url,
                        })

            except Exception as e:
                st.error(f"❌ 错误: {e}")
                import traceback
                st.code(traceback.format_exc())

# 任务列表
st.markdown("---")
st.subheader("📹 历史记录")

if st.session_state.videos:
    for i, v in enumerate(st.session_state.videos):
        with st.expander(v["title"], expanded=(i == 0)):
            st.caption(f"🎯 模型: `{v['model']}` | 📐 尺寸: `{v['size']}`")
            st.write(f"💬 **提示词**: {v['prompt']}")
            if v["video_url"]:
                st.video(v["video_url"])
else:
    st.info("暂无记录，请在上方生成视频")