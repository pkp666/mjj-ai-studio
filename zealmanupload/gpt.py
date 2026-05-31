import streamlit as st
import requests

# --- 核心配置 ---
API_KEY = ""
BASE_URL = "https://yunwu.ai/v1/chat/completions"
MODEL_ID = "gpt-5.2"  # 切换为新模型

st.set_page_config(page_title="GPT-5.2 助手", layout="centered")
st.title("🚀 GPT-5.2 编程与智能专家")

# 1. 初始化会话历史
if "messages" not in st.session_state:
    st.session_state.messages = []

# 2. 渲染历史对话
for msg in st.session_state.messages:
    with st.chat_message(msg["role"]):
        st.markdown(msg["content"])

# 3. 处理用户输入
if prompt := st.chat_input("请输入您的问题..."):
    # 记录用户消息
    st.session_state.messages.append({"role": "user", "content": prompt})
    with st.chat_message("user"):
        st.markdown(prompt)

    # 4. 发送请求
    with st.chat_message("assistant"):
        headers = {
            "Authorization": f"Bearer {API_KEY}",
            "Content-Type": "application/json"
        }
        payload = {
            "model": MODEL_ID,
            "messages": st.session_state.messages, # 包含历史记录
            "stream": False
        }
        
        try:
            response = requests.post(BASE_URL, json=payload, headers=headers)
            response.raise_for_status()
            content = response.json()['choices'][0]['message']['content']
            
            # 显示回答并存入历史
            st.markdown(content)
            st.session_state.messages.append({"role": "assistant", "content": content})
            
        except Exception as e:
            st.error(f"接口调用失败: {str(e)}")