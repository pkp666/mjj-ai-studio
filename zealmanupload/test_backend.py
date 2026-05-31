import requests
import json

API_BASE_URL = 'http://localhost:5001/api'

def test_health():
    """测试后端是否运行"""
    response = requests.get(f'{API_BASE_URL}/health')
    print(f"✅ Health Check: {response.json()}")

def test_create_project():
    """测试创建工程"""
    response = requests.post(f'{API_BASE_URL}/project', json={
        'theme': '测试主题：未来科幻，主角女，15s'
    })
    result = response.json()
    print(f"✅ Create Project: {result['success']}")
    return result['data']['id']

def test_generate_image():
    """测试单张图片生成"""
    payload = {
        'prompt': 'A futuristic female character, cyberpunk style, neon lights',
        'model': 'sora-image',
        'size': '1:1',
        'save_path': 'test_image.png'
    }
    
    print(f"📤 发送请求: {json.dumps(payload, indent=2)}")
    
    response = requests.post(
        f'{API_BASE_URL}/generate/image',
        json=payload,
        timeout=300
    )
    
    print(f"📥 响应状态: {response.status_code}")
    print(f"📥 响应内容: {response.text}")
    
    result = response.json()
    
    if result['success']:
        print(f"✅ 图片生成成功: {result['image_path']}")
    else:
        print(f"❌ 图片生成失败: {result.get('error')}")
    
    return result

if __name__ == '__main__':
    print("=" * 50)
    print("开始后端测试")
    print("=" * 50)
    
    test_health()
    print()
    
    project_id = test_create_project()
    print(f"工程ID: {project_id}")
    print()
    
    test_generate_image()