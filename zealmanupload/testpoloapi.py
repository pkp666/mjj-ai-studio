import requests
import os
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

print("=" * 60)
print("开始测试 PoloAI API（使用 Streamlit 相同配置）")
print("=" * 60)

# 禁用代理（和 Streamlit 完全一致）
os.environ['NO_PROXY'] = '*'
os.environ['no_proxy'] = '*'
print("✓ 已禁用代理")

# 创建 Session（和 Streamlit 完全一致）
session = requests.Session()
session.trust_env = False
session.proxies = {'http': None, 'https': None}

# 配置重试（和 Streamlit 完全一致）
retries = Retry(
    total=3, 
    backoff_factor=1.2, 
    status_forcelist=[429, 500, 502, 503, 504],
    allowed_methods=["GET", "POST"]  # ← 添加这个
)
session.mount("https://", HTTPAdapter(max_retries=retries))
session.mount("http://", HTTPAdapter(max_retries=retries))
print("✓ Session 已配置（含重试机制）")

# 准备请求
headers = {
    "Authorization": "Bearer ",
    "Content-Type": "application/json",
    "Accept": "application/json",  # ← Streamlit 有这个
}

payload = {
    "model": "veo_3_1",
    "stream": False,
    "size": "1280x720",
    "messages": [{"role": "user", "content": [{"type": "text", "text": "a cat"}]}]
}

print("✓ 请求数据已准备")

# 发送请求
print("\n正在发送请求（timeout=300）...")
try:
    resp = session.post(
        "https://poloai.top/v1/chat/completions", 
        headers=headers, 
        json=payload, 
        timeout=300  # 使用 Streamlit 的超时时间
    )
    
    print(f"\n✓ 请求完成")
    print(f"  状态码: {resp.status_code}")
    print(f"\n响应内容:")
    print("-" * 60)
    print(resp.text[:1000])  # 只显示前1000字符
    print("-" * 60)
    
except requests.exceptions.Timeout:
    print("\n✗ 请求超时（300秒）")
    print("  可能原因:")
    print("  1. 网络连接不稳定")
    print("  2. 防火墙阻止")
    print("  3. DNS 解析问题")
    
except Exception as e:
    print(f"\n✗ 错误: {type(e).__name__}: {e}")

print("\n测试结束")