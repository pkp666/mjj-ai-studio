import os
import re
import time
from datetime import datetime
from pathlib import Path

import requests
import streamlit as st
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

# ========== 禁用代理设置 ==========
os.environ['NO_PROXY'] = '*'
os.environ['no_proxy'] = '*'
# =================================

BASE_URL = "https://poloai.top"
IMAGE_UPLOAD_SERVER = "http://43.143.145.118"

st.set_page_config(page_title="Veo视频生成测试", page_icon="🎬", layout="wide")

# 创建 Session 并禁用代理
session = requests.Session()
session.trust_env = False  # 不信任系统环境变量中的代理设置
session.proxies = {
    'http': None,
    'https': None,
}

retries = Retry(
    total=3,
    backoff_factor=1.2,
    status_forcelist=[429, 500, 502, 503, 504],
    allowed_methods=["GET", "POST"],
)
adapter = HTTPAdapter(max_retries=retries)
session.mount("https://", adapter)
session.mount("http://", adapter)


def load_saved_key():
    p = Path(".streamlit/secrets.toml")
    if not p.exists():
        return ""
    try:
        s = p.read_text(encoding="utf-8")
        for line in s.splitlines():
            line = line.strip()
            if line.startswith("API_KEY"):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    except Exception:
        return ""
    return ""


def save_key(k):
    Path(".streamlit").mkdir(parents=True, exist_ok=True)
    Path(".streamlit/secrets.toml").write_text(f'API_KEY="{k}"\n', encoding="utf-8")


if "api_key" not in st.session_state:
    st.session_state.api_key = load_saved_key() or os.getenv("API_KEY", "")

if "videos" not in st.session_state:
    st.session_state.videos = []
if "auto_refresh" not in st.session_state:
    st.session_state.auto_refresh = False
if "last_refresh" not in st.session_state:
    st.session_state.last_refresh = time.time()
if "refresh_interval" not in st.session_state:
    st.session_state.refresh_interval = 5


def headers_json():
    return {
        "Accept": "application/json",
        "Authorization": st.session_state.api_key,
        "Content-Type": "application/json"
    }


def upload_image_to_server(uploaded_file):
    """上传图片到图片服务器"""
    try:
        files = {"image": (uploaded_file.name, uploaded_file.getvalue(), uploaded_file.type)}
        r = session.post(f"{IMAGE_UPLOAD_SERVER}/upload/image", files=files, timeout=(10, 90))
        r.raise_for_status()
        return (r.json() or {}).get("url")
    except Exception as e:
        st.error(f"图片上传失败: {e}")
        return None


def extract_task_id(resp):
    """提取任务ID，支持 veo3-pro:xxx 和 veo3.1:xxx 等多种格式"""
    try:
        content = resp["choices"][0]["message"]["content"]
        # 修正正则：支持点号、连字符、下划线
        m = re.search(r"[A-Za-z0-9._-]+:[A-Za-z0-9_-]+", content)
        return m.group(0) if m else None
    except Exception as e:
        st.warning(f"提取任务ID失败: {e}")
        return None


def extract_video_url(resp):
    """从响应中提取视频URL"""
    try:
        content = resp["choices"][0]["message"]["content"]
        m = re.search(r"https?://[^\s\)\]]+?\.mp4(\?[^\s\)\]]+)?", content)
        return m.group(0) if m else None
    except Exception:
        return None


def create_chat(prompt, model, size, image_urls=None, fl=False):
    """
    创建视频生成请求
    :param prompt: 提示词
    :param model: 基础模型名（如 veo_3_1-landscape-fast）
    :param size: 视频尺寸
    :param image_urls: 图片URL列表
    :param fl: 是否启用首尾帧模式（会自动添加 -fl 后缀）
    """
    # 自动添加 -fl 后缀（如果需要且尚未添加）
    if fl and "-fl" not in model:
        model = f"{model}-fl"
    
    content = [{"type": "text", "text": prompt}]
    for u in (image_urls or []):
        content.append({"type": "image_url", "image_url": {"url": u}})
    
    payload = {
        "model": model,
        "stream": False,
        "size": size,
        "messages": [{"role": "user", "content": content}]
    }
    
    r = session.post(
        f"{BASE_URL}/v1/chat/completions",
        headers=headers_json(),
        json=payload,
        timeout=(10, 300)
    )
    r.raise_for_status()
    return r.json()


def add_video_item(item):
    """添加视频任务到列表（最新的在前面）"""
    st.session_state.videos.insert(0, item)


def get_video_status(video_id):
    """查询视频状态"""
    headers = {
        "Authorization": st.session_state.api_key,
        "Accept": "application/json"
    }
    try:
        r = session.get(
            f"{BASE_URL}/v1/videos/{video_id}",
            headers=headers,
            timeout=(10, 30)
        )
        r.raise_for_status()
        return r.json()
    except requests.exceptions.RequestException as e:
        st.error(f"查询视频状态失败: {e}")
        return {"error": str(e)}


def update_video_tasks():
    """批量更新所有未完成的任务状态"""
    now = time.time()
    for v in st.session_state.videos:
        if v.get("kind") != "task":
            continue
        if v["status"] in ("completed", "failed"):
            continue
        if now - v.get("last_update", 0) < 3:  # 防止过于频繁请求
            continue
        
        try:
            data = get_video_status(v["task_id"])
            v["last_update"] = now
            
            if isinstance(data, dict) and "error" not in data:
                v["status"] = data.get("status", v["status"])
                v["progress"] = data.get("progress", v["progress"])
                v["video_url"] = data.get("video_url", v["video_url"])
        except Exception as e:
            st.warning(f"更新任务 {v['task_id']} 失败: {e}")


def handle_create_result(resp, prompt, mode, model):
    """处理创建请求的返回结果"""
    if not isinstance(resp, dict):
        st.error("响应格式异常")
        return
    
    if "error" in resp:
        err = resp["error"]
        st.error(err.get("message", str(err)))
        return
    
    vid = extract_video_url(resp)
    tid = extract_task_id(resp)
    now = datetime.now().strftime("%H:%M:%S")
    
    # 情况1：直接返回视频URL（立即完成）
    if vid:
        add_video_item({
            "kind": "direct",
            "title": f"{mode} | {now}",
            "created_at": now,
            "model": model,
            "prompt": prompt,
            "status": "completed",
            "progress": 100,
            "video_url": vid,
        })
        st.success("✅ 视频已生成！")
        return
    
    # 情况2：返回任务ID（需要轮询）
    if tid:
        add_video_item({
            "kind": "task",
            "title": f"{mode} | {now}",
            "created_at": now,
            "model": model,
            "prompt": prompt,
            "status": "queued",
            "progress": 0,
            "video_url": None,
            "task_id": tid,
            "last_update": 0.0,
        })
        st.info(f"📋 任务已创建: {tid}")
        return
    
    # 情况3：未知格式
    add_video_item({
        "kind": "unknown",
        "title": f"{mode} | {now}",
        "created_at": now,
        "model": model,
        "prompt": prompt,
        "status": "unknown",
        "progress": 0,
        "video_url": None,
        "raw": resp,
    })
    st.warning("⚠️ 无法解析响应格式，请查看原始数据")


# ==================== 页面布局 ====================

st.title("🎬 Veo视频生成测试工具")

with st.sidebar:
    st.header("⚙️ 配置")
    
    # API Key 输入
    api_key_input = st.text_input("API_KEY", value=st.session_state.api_key, type="password")
    if api_key_input.strip() != st.session_state.api_key:
        st.session_state.api_key = api_key_input.strip()
        if st.session_state.api_key:
            save_key(st.session_state.api_key)
    
    st.markdown("---")
    
    # 模型配置
    orientation = st.selectbox(
        "视频方向",
        ["auto", "portrait", "landscape"],
        format_func=lambda x: {"auto": "自动", "portrait": "竖屏", "landscape": "横屏"}[x]
    )
    fast = st.toggle("快速模式 (fast)", value=False)
    size = st.selectbox("视频尺寸", ["720x1280", "1280x720"])
    
    # 动态生成模型名称
    model = "veo_3_1"
    if orientation != "auto":
        model += f"-{orientation}"
    if fast:
        model += "-fast"
    
    st.caption(f"**当前模型**: `{model}`")
    st.info("📝 提示：Veo 默认生成 8 秒视频")
    
    st.markdown("---")
    
    # 自动刷新设置
    st.session_state.auto_refresh = st.toggle("启用自动刷新", value=st.session_state.auto_refresh)
    if st.session_state.auto_refresh:
        st.session_state.refresh_interval = st.slider(
            "刷新间隔（秒）",
            3, 15,
            st.session_state.refresh_interval
        )
    
    st.markdown("---")
    st.caption("""
    **模式说明**：
    - **文生视频**：纯文字描述
    - **参考图（单图）**：1张图+文字
    - **首尾帧**：2张图，AI补中间
    - **参考图（多图）**：最多3张图+文字
    """)

# ==================== 生成模式选择 ====================

mode = st.radio(
    "选择生成模式",
    ["文生视频", "参考图生视频（单图）", "首尾帧生视频", "参考图生视频（多图）"],
    horizontal=True
)

# ==================== 表单区域 ====================

with st.form("video_form", clear_on_submit=False):
    
    # ---------- 模式1：文生视频 ----------
    if mode == "文生视频":
        prompt = st.text_area("输入提示词", height=110, placeholder="例如：A serene lake at sunset with mountains in the background")
        submit = st.form_submit_button("🎬 生成视频", type="primary")
        
        if submit:
            if not st.session_state.api_key:
                st.error("❌ 请先填写 API_KEY")
            elif not prompt.strip():
                st.error("❌ 请输入提示词")
            else:
                with st.spinner("正在生成视频..."):
                    try:
                        resp = create_chat(prompt.strip(), model, size)
                        handle_create_result(resp, prompt.strip(), mode, model)
                        with st.expander("查看原始响应", expanded=False):
                            st.json(resp)
                    except requests.exceptions.Timeout:
                        st.warning("⏱️ 请求超时。任务可能在后台排队，请稍后刷新任务列表。")
                    except requests.exceptions.RequestException as e:
                        st.error(f"❌ 网络请求失败: {e}")
                    except Exception as e:
                        st.error(f"❌ 未知错误: {e}")
    
    # ---------- 模式2：参考图生视频（单图）----------
    elif mode == "参考图生视频（单图）":
        img = st.file_uploader("上传参考图", type=["png", "jpg", "jpeg", "webp"], key="ref_single")
        if img:
            st.image(img, width=300, caption="参考图预览")
        
        prompt = st.text_area("输入提示词", height=130, placeholder="描述你想要的视频动作或场景")
        submit = st.form_submit_button("🎬 生成视频", type="primary")
        
        if submit:
            if not st.session_state.api_key:
                st.error("❌ 请先填写 API_KEY")
            elif not img:
                st.error("❌ 请上传参考图")
            elif not prompt.strip():
                st.error("❌ 请输入提示词")
            else:
                with st.spinner("正在上传图片并生成视频..."):
                    try:
                        u = upload_image_to_server(img)
                        if not u:
                            st.error("图片上传失败，请重试")
                        else:
                            resp = create_chat(prompt.strip(), model, size, [u], fl=False)
                            handle_create_result(resp, prompt.strip(), mode, model)
                            with st.expander("查看原始响应", expanded=False):
                                st.json(resp)
                    except requests.exceptions.Timeout:
                        st.warning("⏱️ 请求超时。任务可能在后台排队，请稍后刷新任务列表。")
                    except requests.exceptions.RequestException as e:
                        st.error(f"❌ 网络请求失败: {e}")
                    except Exception as e:
                        st.error(f"❌ 未知错误: {e}")
    
    # ---------- 模式3：首尾帧生视频 ----------
    elif mode == "首尾帧生视频":
        c1, c2 = st.columns(2)
        with c1:
            first = st.file_uploader("上传首帧", type=["png", "jpg", "jpeg", "webp"], key="ft_first")
            if first:
                st.image(first, width=250, caption="首帧")
        with c2:
            last = st.file_uploader("上传尾帧", type=["png", "jpg", "jpeg", "webp"], key="ft_last")
            if last:
                st.image(last, width=250, caption="尾帧")
        
        prompt = st.text_area("输入提示词（可选）", height=130, placeholder="留空则自动根据首尾帧生成")
        submit = st.form_submit_button("🎬 生成视频", type="primary")
        
        if submit:
            if not st.session_state.api_key:
                st.error("❌ 请先填写 API_KEY")
            elif not first or not last:
                st.error("❌ 请上传首帧和尾帧")
            else:
                with st.spinner("正在上传图片并生成视频..."):
                    try:
                        u1 = upload_image_to_server(first)
                        u2 = upload_image_to_server(last)
                        if not u1 or not u2:
                            st.error("图片上传失败，请重试")
                        else:
                            p = prompt.strip() or "根据首尾帧生成视频"
                            resp = create_chat(p, model, size, [u1, u2], fl=True)
                            handle_create_result(resp, p, mode, model)
                            with st.expander("查看原始响应", expanded=False):
                                st.json(resp)
                    except requests.exceptions.Timeout:
                        st.warning("⏱️ 请求超时。任务可能在后台排队，请稍后刷新任务列表。")
                    except requests.exceptions.RequestException as e:
                        st.error(f"❌ 网络请求失败: {e}")
                    except Exception as e:
                        st.error(f"❌ 未知错误: {e}")
    
    # ---------- 模式4：参考图生视频（多图）----------
    else:
        c1, c2, c3 = st.columns(3)
        with c1:
            ref1 = st.file_uploader("参考图 1（必选）", type=["png", "jpg", "jpeg", "webp"], key="ref_img1")
            if ref1:
                st.image(ref1, width=200)
        with c2:
            ref2 = st.file_uploader("参考图 2（可选）", type=["png", "jpg", "jpeg", "webp"], key="ref_img2")
            if ref2:
                st.image(ref2, width=200)
        with c3:
            ref3 = st.file_uploader("参考图 3（可选）", type=["png", "jpg", "jpeg", "webp"], key="ref_img3")
            if ref3:
                st.image(ref3, width=200)
        
        prompt = st.text_area("输入提示词", height=130, placeholder="描述你想要的视频动作或场景")
        submit = st.form_submit_button("🎬 生成视频", type="primary")
        
        if submit:
            if not st.session_state.api_key:
                st.error("❌ 请先填写 API_KEY")
            elif not ref1:
                st.error("❌ 请至少上传 1 张参考图（参考图 1）")
            elif not prompt.strip():
                st.error("❌ 请输入提示词")
            else:
                with st.spinner("正在上传图片并生成视频..."):
                    try:
                        image_urls = []
                        if ref1:
                            u = upload_image_to_server(ref1)
                            if u:
                                image_urls.append(u)
                        if ref2:
                            u = upload_image_to_server(ref2)
                            if u:
                                image_urls.append(u)
                        if ref3:
                            u = upload_image_to_server(ref3)
                            if u:
                                image_urls.append(u)
                        
                        if not image_urls:
                            st.error("所有图片上传失败，请重试")
                        else:
                            resp = create_chat(prompt.strip(), model, size, image_urls, fl=False)
                            handle_create_result(resp, prompt.strip(), mode, model)
                            with st.expander("查看原始响应", expanded=False):
                                st.json(resp)
                    except requests.exceptions.Timeout:
                        st.warning("⏱️ 请求超时。任务可能在后台排队,请稍后刷新任务列表。")
                    except requests.exceptions.RequestException as e:
                        st.error(f"❌ 网络请求失败: {e}")
                    except Exception as e:
                        st.error(f"❌ 未知错误: {e}")

# ==================== 任务列表区域 ====================

st.markdown("---")
st.subheader("📹 视频任务列表")

# 自动刷新逻辑
if st.session_state.auto_refresh and st.session_state.videos:
    now = time.time()
    if now - st.session_state.last_refresh >= st.session_state.refresh_interval:
        update_video_tasks()
        st.session_state.last_refresh = now
        st.rerun()

# 手动刷新按钮
if st.session_state.videos:
    if st.button("🔄 手动刷新全部任务", type="secondary"):
        update_video_tasks()
        st.rerun()

# 显示任务列表
if not st.session_state.videos:
    st.info("暂无视频任务，请在上方创建")
else:
    for i, v in enumerate(st.session_state.videos):
        title = v.get("title") or f"{v.get('created_at', '')} | {v.get('status', '')}"
        
        with st.expander(title, expanded=(i == 0)):
            col1, col2 = st.columns([3, 1])
            
            with col1:
                st.caption(f"**模型**: {v.get('model', 'N/A')}")
                st.write(f"**提示词**: {v.get('prompt', 'N/A')}")
                
                # 状态显示
                status = v.get("status", "unknown")
                progress = v.get("progress", 0)
                
                if status == "completed":
                    st.success(f"✅ 已完成 ({progress}%)")
                elif status == "failed":
                    st.error(f"❌ 生成失败")
                elif status == "queued":
                    st.info(f"⏳ 排队中 ({progress}%)")
                else:
                    st.warning(f"🔄 处理中 ({progress}%)")
            
            with col2:
                # 刷新按钮（仅针对未完成的任务）
                if v.get("kind") == "task" and status not in ("completed", "failed"):
                    if st.button("🔄 刷新", key=f"refresh_{i}"):
                        data = get_video_status(v["task_id"])
                        if isinstance(data, dict) and "error" not in data:
                            v["status"] = data.get("status", v["status"])
                            v["progress"] = data.get("progress", v["progress"])
                            v["video_url"] = data.get("video_url", v["video_url"])
                            v["last_update"] = time.time()
                        st.rerun()
            
            # 视频显示
            if v.get("video_url"):
                st.video(v["video_url"])
                st.markdown(f"[⬇️ 下载视频]({v['video_url']})")
            
            # 显示原始数据（用于调试）
            if v.get("kind") == "unknown":
                with st.expander("原始响应数据", expanded=False):
                    st.json(v.get("raw", {}))

# ==================== 页脚 ====================

st.markdown("---")
st.caption("💡 提示：如果任务长时间未完成，请尝试手动刷新或联系API提供商")