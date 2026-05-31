"""
Nano Banana 图片生成器 - Flask后端
"""
from flask import Flask, render_template, request, jsonify, send_from_directory
import requests
import json
from pathlib import Path
from datetime import datetime
import time
import threading
from queue import Queue

app = Flask(__name__)

# 硬编码配置
API_KEY = ""
API_BASE_URL = "https://grsai.dakka.com.cn"
UPLOAD_SERVER = "http://43.143.145.118:8085"

# 目录配置
IMAGE_DIR = Path("static/images")
IMAGE_DIR.mkdir(parents=True, exist_ok=True)
LOG_FILE = Path("tasks_log.json")
TASKS_FILE = Path("tasks_state.json")

# 任务状态存储
tasks = {}
task_lock = threading.Lock()


def load_tasks():
    """加载任务状态"""
    if TASKS_FILE.exists():
        try:
            with open(TASKS_FILE, 'r', encoding='utf-8') as f:
                return json.load(f)
        except:
            return {}
    return {}


def save_tasks():
    """保存任务状态"""
    with task_lock:
        with open(TASKS_FILE, 'w', encoding='utf-8') as f:
            json.dump(tasks, f, ensure_ascii=False, indent=2)


def save_log(log_entry):
    """保存日志"""
    logs = []
    if LOG_FILE.exists():
        with open(LOG_FILE, 'r', encoding='utf-8') as f:
            logs = json.load(f)
    logs.insert(0, log_entry)
    with open(LOG_FILE, 'w', encoding='utf-8') as f:
        json.dump(logs, f, ensure_ascii=False, indent=2)


def save_image(image_url, prompt):
    """保存图片到本地"""
    try:
        response = requests.get(image_url, timeout=30)
        if response.status_code == 200:
            timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
            safe_prompt = "".join(c for c in prompt[:30] if c.isalnum() or c in (' ', '-', '_')).strip().replace(' ', '_')
            filename = f"{timestamp}_{safe_prompt}.png"
            filepath = IMAGE_DIR / filename
            with open(filepath, 'wb') as f:
                f.write(response.content)
            return f"/static/images/{filename}"
        return None
    except Exception as e:
        print(f"保存图片失败: {e}")
        return None


def upload_image(file):
    """上传图片到中转服务器"""
    try:
        upload_url = f"{UPLOAD_SERVER.rstrip('/')}/upload/image"
        files = {'image': (file.filename, file.read(), file.content_type)}
        response = requests.post(upload_url, files=files, 
                               headers={"ngrok-skip-browser-warning": "true"}, timeout=60)
        if response.status_code == 200:
            result = response.json()
            return result.get('url') or result.get('data', {}).get('url')
        return None
    except Exception as e:
        print(f"图片上传失败: {e}")
        return None


def generate_image(prompt, model, aspect_ratio, image_size, reference_urls=None):
    """调用API生成图片"""
    try:
        url = f"{API_BASE_URL}/v1/draw/nano-banana"
        headers = {"Content-Type": "application/json", "Authorization": f"Bearer {API_KEY}"}
        data = {
            "model": model,
            "prompt": prompt,
            "aspectRatio": aspect_ratio,
            "imageSize": image_size,
            "shutProgress": True,
            "webHook": "-1"
        }
        if reference_urls:
            data["urls"] = reference_urls
        
        response = requests.post(url, headers=headers, json=data, timeout=10)
        if response.status_code == 200:
            result = response.json()
            if result.get('code') == 0:
                return result.get('data', {}).get('id')
        return None
    except Exception as e:
        print(f"生成图片失败: {e}")
        return None


def get_result(task_id):
    """获取生成结果"""
    try:
        url = f"{API_BASE_URL}/v1/draw/result"
        headers = {"Content-Type": "application/json", "Authorization": f"Bearer {API_KEY}"}
        response = requests.post(url, headers=headers, json={"id": task_id}, timeout=10)
        
        if response.status_code == 200:
            result = response.json()
            code = result.get('code')
            if code == 0:
                return result.get('data')
            elif code == -22:
                return {'status': 'not_found', 'error': '任务不存在'}
        return None
    except Exception as e:
        return None


def check_task_worker(task_id, prompt, start_time):
    """后台任务检查器"""
    max_time = 600
    while time.time() - start_time < max_time:
        result = get_result(task_id)
        if result:
            status = result.get('status')
            
            with task_lock:
                if status == 'not_found':
                    tasks[task_id]['status'] = 'not_found'
                    tasks[task_id]['error'] = '任务不存在'
                    save_tasks()
                    save_log({
                        'task_id': task_id,
                        'time': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                        'prompt': prompt,
                        'status': 'not_found',
                        'error': '任务不存在'
                    })
                    return
                elif status == 'succeeded':
                    tasks[task_id]['status'] = 'succeeded'
                    tasks[task_id]['progress'] = 100
                    
                    # 保存图片
                    saved_files = []
                    results = result.get('results', [])
                    tasks[task_id]['results'] = []
                    
                    for res in results:
                        filepath = save_image(res['url'], prompt)
                        if filepath:
                            saved_files.append(filepath)
                            tasks[task_id]['results'].append({
                                'url': res['url'],
                                'local_path': filepath
                            })
                    
                    save_tasks()
                    save_log({
                        'task_id': task_id,
                        'time': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                        'prompt': prompt,
                        'status': 'succeeded',
                        'saved_files': saved_files
                    })
                    return
                elif status == 'failed':
                    tasks[task_id]['status'] = 'failed'
                    tasks[task_id]['error'] = f"{result.get('failure_reason', 'Unknown')} - {result.get('error', '')}"
                    save_tasks()
                    save_log({
                        'task_id': task_id,
                        'time': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                        'prompt': prompt,
                        'status': 'failed',
                        'error': tasks[task_id]['error']
                    })
                    return
                else:
                    # 更新进度
                    if 'progress' in result:
                        tasks[task_id]['progress'] = result.get('progress', 0)
                        save_tasks()
        
        time.sleep(10)
    
    # 超时
    with task_lock:
        tasks[task_id]['status'] = 'timeout'
        save_tasks()
        save_log({
            'task_id': task_id,
            'time': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
            'prompt': prompt,
            'status': 'timeout'
        })


# ==================== 路由 ====================

@app.route('/')
def index():
    """首页"""
    return render_template('index.html')


@app.route('/api/generate', methods=['POST'])
def api_generate():
    """生成图片"""
    data = request.form
    prompt = data.get('prompt', '').strip()
    
    if not prompt:
        return jsonify({'success': False, 'error': '请输入提示词'})
    
    model = data.get('model', 'nano-banana-fast')
    aspect_ratio = data.get('aspect_ratio', 'auto')
    image_size = data.get('image_size', '1K')
    
    # 处理参考图
    reference_urls = []
    files = request.files.getlist('reference_images')
    for file in files:
        if file and file.filename:
            url = upload_image(file)
            if url:
                reference_urls.append(url)
    
    # 生成图片
    task_id = generate_image(prompt, model, aspect_ratio, image_size, 
                            reference_urls if reference_urls else None)
    
    if task_id:
        with task_lock:
            tasks[task_id] = {
                'prompt': prompt,
                'model': model,
                'status': 'processing',
                'start_time': time.time(),
                'progress': 0
            }
            save_tasks()
        
        # 启动后台线程
        threading.Thread(target=check_task_worker, 
                        args=(task_id, prompt, time.time()), 
                        daemon=True).start()
        
        return jsonify({'success': True, 'task_id': task_id})
    else:
        return jsonify({'success': False, 'error': '任务创建失败'})


@app.route('/api/tasks', methods=['GET'])
def api_tasks():
    """获取所有任务"""
    with task_lock:
        return jsonify(tasks)


@app.route('/api/task/<task_id>', methods=['GET'])
def api_task(task_id):
    """获取单个任务"""
    with task_lock:
        if task_id in tasks:
            return jsonify({'success': True, 'task': tasks[task_id]})
        else:
            return jsonify({'success': False, 'error': '任务不存在'})


@app.route('/api/query/<task_id>', methods=['GET'])
def api_query(task_id):
    """手动查询任务"""
    result = get_result(task_id)
    if result:
        return jsonify({'success': True, 'result': result})
    else:
        return jsonify({'success': False, 'error': '无法获取任务信息'})


@app.route('/api/clear_completed', methods=['POST'])
def api_clear_completed():
    """清除已完成的任务"""
    with task_lock:
        global tasks
        tasks = {k: v for k, v in tasks.items() if v.get('status') == 'processing'}
        save_tasks()
    return jsonify({'success': True})


@app.route('/api/images', methods=['GET'])
def api_images():
    """获取已保存的图片列表"""
    images = []
    for ext in ['*.png', '*.jpg', '*.jpeg']:
        for img in sorted(IMAGE_DIR.glob(ext), key=lambda x: x.stat().st_mtime, reverse=True):
            images.append({
                'filename': img.name,
                'path': f"/static/images/{img.name}",
                'size': img.stat().st_size
            })
    return jsonify(images)


if __name__ == '__main__':
    # 启动时恢复任务
    tasks = load_tasks()
    for task_id, task_info in tasks.items():
        if task_info.get('status') == 'processing':
            threading.Thread(
                target=check_task_worker,
                args=(task_id, task_info['prompt'], task_info['start_time']),
                daemon=True
            ).start()
    
    app.run(debug=True, host='0.0.0.0', port=5000, threaded=True)