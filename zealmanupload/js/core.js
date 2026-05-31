// ==================== 配置 ====================
const API_BASE_URL = 'http://localhost:5001/api';
const STATIC_BASE_URL = 'http://localhost:5001';

// ==================== 全局状态 ====================
let isCanvasPanInitialized = false;
let isGlobalListenersInitialized = false;
let isContextMenuInitialized = false;
let hasUnsavedChanges = false;

let currentProject = null;
let projects = [];

// 画布状态
let layers = [];
let selectedLayerId = null;
let layerCounter = 0;
let isDraggingLayer = false;
let dragOffsetX = 0;
let dragOffsetY = 0;
let artboardRect = null;
let handleElements = {};
let isRotating = false;
let isResizing = false;
let handleDragState = {};
let isCanvasPanning = false;
let canvasPanStart = { x: 0, y: 0 };

// ==================== 尺寸映射表 ====================
const SIZE_MAPPING = {
    "1:1": {
        grs: "1:1",
        "yunwu-gemini": "1:1",
        "yunwu-mj": null
    },
    "16:9": {
        grs: "3:2",
        "yunwu-gemini": "16:9",
        "yunwu-mj": null
    },
    "9:16": {
        grs: "2:3",
        "yunwu-gemini": "9:16",
        "yunwu-mj": null
    },
    "2:3": {
        grs: "2:3",
        "yunwu-gemini": "9:16",
        "yunwu-mj": null
    },
    "3:2": {
        grs: "3:2",
        "yunwu-gemini": "16:9",
        "yunwu-mj": null
    }
};

// ==================== API 调用 ====================
const API = {
    async getProjects() {
        const response = await fetch(`${API_BASE_URL}/projects`);
        const result = await response.json();
        return result.success ? result.data : [];
    },
    
    async createProject(theme) {
        const response = await fetch(`${API_BASE_URL}/project`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme })
        });
        const result = await response.json();
        if (!result.success) throw new Error(result.error);
        return result.data;
    },
    
    async getProject(projectId) {
        const response = await fetch(`${API_BASE_URL}/project/${projectId}`);
        const result = await response.json();
        if (!result.success) throw new Error(result.error);
        return result.data;
    },
    
    async updateProject(projectId, updates) {
        const response = await fetch(`${API_BASE_URL}/project/${projectId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(updates)
        });
        const result = await response.json();
        if (!result.success) throw new Error(result.error);
        return result.data;
    },
    
    generateScript(projectId, onProgress, onComplete, onError) {
        fetch(`${API_BASE_URL}/generate/script`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ project_id: projectId })
        }).then(response => {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

            function read() {
                reader.read().then(({ done, value }) => {
                    if (done) return;
                    
                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop();

                    for (const line of lines) {
                        if (line.trim().startsWith('data: ')) {
                            try {
                                const rawData = line.trim().slice(6);
                                if (rawData === "[DONE]") {
                                    onComplete();
                                    return;
                                }
                                const data = JSON.parse(rawData);
                                
                                if (data.error) {
                                    onError(data.error);
                                    return;
                                }
                                
                                if (data.step) onProgress(data);
                                
                                if (data.segments || data.id || data.project) {
                                    onComplete(data.project || data);
                                    return;
                                }
                            } catch (e) {
                                console.warn("解析行失败，等待更多数据", e);
                            }
                        }
                    }
                    read();
                });
            }
            read();
        }).catch(onError);
    },
    
    generateBatch(projectId, mode, onProgress, onComplete, onError) {
        fetch(`${API_BASE_URL}/generate/batch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ project_id: projectId, mode })
        }).then(response => {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            
            function read() {
                reader.read().then(({ done, value }) => {
                    if (done) {
                        onComplete();
                        return;
                    }
                    
                    const text = decoder.decode(value);
                    const lines = text.split('\n');
                    
                    for (const line of lines) {
                        if (line.startsWith('data: ')) {
                            const data = JSON.parse(line.slice(6));
                            
                            if (data.error) {
                                onError(data.error);
                                return;
                            }
                            
                            onProgress(data);
                            
                            if (data.project) {
                                onComplete(data.project);
                                return;
                            }
                        }
                    }
                    
                    read();
                });
            }
            
            read();
        }).catch(onError);
    },
    
    async updateLLMProvider(provider) {
        const response = await fetch(`${API_BASE_URL}/settings/llm`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider })
        });
        const result = await response.json();
        if (!result.success) throw new Error(result.error);
        return result;
    }
};

// ==================== 通用资源处理函数 ====================
function getDisplayName(resourceType, resourceId, resourceData) {
    const data = resourceData || {};
    return data.name || resourceId;
}

function extractResources(segments, fieldName) {
    const resources = new Set();
    segments.forEach(seg => {
        const value = seg[fieldName];
        if (value) {
            if (fieldName === 'js') {
                value.split(',').forEach(item => {
                    const trimmed = item.trim();
                    if (trimmed && trimmed !== 'none' && trimmed !== '') {
                        resources.add(trimmed);
                    }
                });
            } else {
                const trimmed = value.trim();
                if (trimmed && trimmed !== 'none' && trimmed !== '') {
                    resources.add(trimmed);
                }
            }
        }
    });
    return Array.from(resources).sort();
}

// ==================== 画布功能 ====================
const Canvas = {
    init() {
        initHandles();
        const artboard = document.getElementById('artboard-container');
        artboard.addEventListener('mousedown', (e) => {
            if (e.target === artboard) deselectAll();
        });
    },
    
    addLayer(src, type, name) {
        layerCounter++;
        const id = `layer-${layerCounter}`;
        const artboard = document.getElementById('artboard-container');
        artboardRect = artboard.getBoundingClientRect();
        
        const img = new Image();
        img.crossOrigin = 'Anonymous';
        img.src = src;
        
        img.onload = () => {
            let width = img.width;
            let height = img.height;
            const maxWidth = artboard.clientWidth * 0.4;
            const maxHeight = artboard.clientHeight * 0.4;
            
            if (width > maxWidth || height > maxHeight) {
                const ratio = Math.min(maxWidth / width, maxHeight / height);
                width *= ratio;
                height *= ratio;
            }
            
            const newLayer = {
                id, src, type, name,
                x: (artboard.clientWidth - width) / 2,
                y: (artboard.clientHeight - height) / 2,
                width, height,
                originalWidth: img.width,
                originalHeight: img.height,
                scale: 1,
                rotation: 0,
                zIndex: layers.length,
                isVisible: true,
                el: null
            };
            
            const layerEl = document.createElement('div');
            layerEl.id = id;
            layerEl.className = 'draggable-layer';
            layerEl.style.backgroundImage = `url(${src})`;
            layerEl.style.width = `${width}px`;
            layerEl.style.height = `${height}px`;
            newLayer.el = layerEl;
            
            artboard.appendChild(layerEl);
            layers.push(newLayer);
            
            renderLayerList();
            updateLayerStyle(newLayer);
            selectLayer(id);
            
            layerEl.addEventListener('mousedown', onLayerMouseDown);
        };
    },
    
    clear() {
        layers.forEach(layer => layer.el.remove());
        layers = [];
        layerCounter = 0;
        deselectAll();
        renderLayerList();
    },
    
    exportImage() {
        const artboard = document.getElementById('artboard-container');
        const canvas = document.createElement('canvas');
        canvas.width = artboard.clientWidth;
        canvas.height = artboard.clientHeight;
        const ctx = canvas.getContext('2d');
        
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        
        const sortedLayers = [...layers].sort((a, b) => a.zIndex - b.zIndex);
        
        let loadedCount = 0;
        sortedLayers.forEach(layer => {
            if (!layer.isVisible) return;
            
            const img = new Image();
            img.crossOrigin = 'Anonymous';
            img.onload = () => {
                ctx.save();
                const centerX = layer.x + layer.width / 2;
                const centerY = layer.y + layer.height / 2;
                ctx.translate(centerX, centerY);
                ctx.rotate(layer.rotation * Math.PI / 180);
                ctx.scale(layer.scale, layer.scale);
                ctx.drawImage(img, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
                ctx.restore();
                
                loadedCount++;
                if (loadedCount === sortedLayers.filter(l => l.isVisible).length) {
                    const link = document.createElement('a');
                    link.download = `canvas_${Date.now()}.png`;
                    link.href = canvas.toDataURL('image/png');
                    link.click();
                }
            };
            img.src = layer.src;
        });
    },
    
};
const UI = {
            renderProjectList() {
                const selector = document.getElementById('project-selector');
                selector.innerHTML = '<option value="">选择工程...</option>';
                
                projects.forEach(proj => {
                    const option = document.createElement('option');
                    option.value = proj.id;
                    option.textContent = `${proj.theme.substring(0, 30)}... (${proj.id})`;
                    selector.appendChild(option);
                });
                
                if (currentProject) {
                    selector.value = currentProject.id;
                }
            },
            
            renderProject() {
                if (!currentProject) {
                    document.getElementById('theme-input').value = '';
                    document.getElementById('theme-input').disabled = true;
                    document.getElementById('generate-script-btn').disabled = false;
                    return;
                }
                
                document.getElementById('theme-input').value = currentProject.theme;
                document.getElementById('theme-input').disabled = false;
                document.getElementById('generate-script-btn').disabled = false;
                
                const characters = this.extractCharacters(currentProject.segments || []);
                const scenes = this.extractScenes(currentProject.segments || []);
                
                document.getElementById('stat-characters').textContent = characters.length;
                document.getElementById('stat-scenes').textContent = scenes.length;
                document.getElementById('stat-segments').textContent = (currentProject.segments || []).length;
                document.getElementById('stat-conversations').textContent = (currentProject.conversations || []).length;
                
                const scriptContent = document.getElementById('script-content');
                if (currentProject.script) {
                    scriptContent.innerHTML = `<p class="whitespace-pre-wrap">${currentProject.script}</p>`;
                } else {
                    scriptContent.innerHTML = '<p class="text-zinc-400 text-center py-8">暂无剧本，请先生成</p>';
                }
                
                this.renderSegmentsPreview();
                this.renderAssets();
                this.renderConversations();
            },
            
            renderSegmentsPreview() {
                const container = document.getElementById('segments-preview');
                // ✅ 确保从 currentProject.segments 读取
                const segments = currentProject.segments || [];
                
                if (segments.length === 0) {
                    container.innerHTML = '<p class="text-zinc-400 text-center py-8">暂无分镜</p>';
                    return;
                }
                
                container.innerHTML = segments.map(seg => `
                    <div class="border border-zinc-200 dark:border-zinc-700 rounded-lg p-3 bg-zinc-800/20">
                        <div class="flex items-start space-x-3">
                            <div class="flex-shrink-0 w-10 h-10 bg-indigo-600 rounded flex items-center justify-center text-white font-bold">
                                ${seg.segment_id}
                            </div>
                            <div class="flex-1">
                                <div class="flex justify-between mb-1">
                                    <span class="text-sm font-bold text-indigo-400">${seg.time_range}</span>
                                    <span class="text-[10px] text-zinc-500 uppercase">${seg.local}</span>
                                </div>
                                <p class="text-sm text-zinc-200 leading-relaxed">${seg.cap}</p>
                                <div class="mt-2 flex flex-wrap gap-2">
                                    ${seg.js ? seg.js.split(',').map(id => `<span class="text-[10px] bg-zinc-700 px-1.5 py-0.5 rounded text-zinc-300">👤 ${id}</span>`).join('') : ''}
                                </div>
                            </div>
                        </div>
                    </div>
                `).join('');
            },
            
            renderAssets() {
                this.renderCharacters();
                this.renderScenes();
                this.renderStoryboards();
            },
            
            renderCharacters() {
                const container = document.getElementById('characters-grid');
                const characters = this.extractCharacters(currentProject.segments || []);
                
                if (characters.length === 0) {
                    container.innerHTML = '<p class="text-zinc-400 col-span-full text-center py-8">暂无人物，请先生成剧本</p>';
                    return;
                }
                
                container.innerHTML = characters.map(charId => {
                    const char = currentProject.characters[charId] || {};
                    const displayName = getDisplayName('character', charId, char);  // ✅ 使用显示名称
                    
                    return `
                        <div class="card">
                            <h4 class="font-bold mb-3">${displayName}</h4>
                            
                            ${char.base_img ? `
                                <div class="mb-3">
                                    <img src="${STATIC_BASE_URL}/${char.base_img}" class="w-full rounded-lg" alt="基础图" />
                                    <p class="text-xs text-zinc-500 mt-1">基础图</p>
                                </div>
                            ` : '<p class="text-zinc-400 text-sm mb-3">未生成基础图</p>'}
                            
                            ${char.view_img ? `
                                <div class="mb-3">
                                    <img src="${STATIC_BASE_URL}/${char.view_img}" class="w-full rounded-lg" alt="多角度图" />
                                    <p class="text-xs text-zinc-500 mt-1">多角度图</p>
                                </div>
                            ` : '<p class="text-zinc-400 text-sm mb-3">未生成多角度图</p>'}
                            
                            <p class="text-xs text-zinc-500 break-words">${char.prompt || '暂无提示词'}</p>
                            
                            <button class="btn-secondary text-xs mt-3 w-full add-to-canvas-btn" data-type="character" data-id="${charId}">
                                ➕ 添加到画布
                            </button>
                        </div>
                    `;
                }).join('');
                
                // 绑定添加到画布事件
                container.querySelectorAll('.add-to-canvas-btn').forEach(btn => {
                    btn.addEventListener('click', (e) => {
                        const charId = e.target.dataset.id;
                        const char = currentProject.characters[charId];
                        if (char && char.base_img) {
                            Canvas.addLayer(
                                `${STATIC_BASE_URL}/${char.base_img}`,
                                'character',
                                charId
                            );
                            // 切换到画布Tab
                            document.querySelector('[data-tab="canvas"]').click();
                        }
                    });
                });
            },
            
            renderScenes() {
                const container = document.getElementById('scenes-grid');
                const scenes = this.extractScenes(currentProject.segments || []);
                
                if (scenes.length === 0) {
                    container.innerHTML = '<p class="text-zinc-400 col-span-full text-center py-8">暂无场景，请先生成剧本</p>';
                    return;
                }
                
                container.innerHTML = scenes.map(sceneId => {
                    const scene = currentProject.scenes[sceneId] || {};
                    const displayName = getDisplayName('scene', sceneId, scene);  // ✅ 使用显示名称
                    
                    return `
                        <div class="card">
                            <h4 class="font-bold mb-3">${displayName}</h4>
                            
                            ${scene.img ? `
                                <div class="mb-3">
                                    <img src="${STATIC_BASE_URL}/${scene.img}" class="w-full rounded-lg" alt="场景图" />
                                </div>
                            ` : '<p class="text-zinc-400 text-sm mb-3">未生成场景图</p>'}
                            
                            <p class="text-xs text-zinc-500 break-words">${scene.prompt || '暂无提示词'}</p>
                            
                            <button class="btn-secondary text-xs mt-3 w-full add-to-canvas-btn" data-type="scene" data-id="${sceneId}">
                                ➕ 添加到画布
                            </button>
                        </div>
                    `;
                }).join('');
                
                // 绑定添加到画布事件
                container.querySelectorAll('.add-to-canvas-btn').forEach(btn => {
                    btn.addEventListener('click', (e) => {
                        const sceneId = e.target.dataset.id;
                        const scene = currentProject.scenes[sceneId];
                        if (scene && scene.img) {
                            Canvas.addLayer(
                                `${STATIC_BASE_URL}/${scene.img}`,
                                'scene',
                                sceneId
                            );
                            // 切换到画布Tab
                            document.querySelector('[data-tab="canvas"]').click();
                        }
                    });
                });
            },
            
            renderStoryboards() {
                const container = document.getElementById('storyboards-grid');
                const segments = currentProject.segments || [];
                
                if (segments.length === 0) {
                    container.innerHTML = '<p class="text-zinc-400 col-span-full text-center py-8">暂无分镜，请先生成剧本</p>';
                    return;
                }
                
                container.innerHTML = segments.map(seg => `
                    <div class="card">
                        <div class="flex items-center justify-between mb-3">
                            <h4 class="font-bold">分镜 ${seg.segment_id}</h4>
                            <span class="text-xs text-zinc-500">${seg.time_range || ''}</span>
                        </div>
                        
                        ${seg.img ? `
                            <div class="mb-3">
                                <img src="${STATIC_BASE_URL}/${seg.img}" class="w-full rounded-lg" alt="分镜图" />
                            </div>
                        ` : '<p class="text-zinc-400 text-sm mb-3">未生成分镜图</p>'}
                        
                        <p class="text-xs text-zinc-600 dark:text-zinc-400 mb-2">${seg.cap || ''}</p>
                        <p class="text-xs text-zinc-500 break-words">${seg.edesc || '暂无提示词'}</p>
                    </div>
                `).join('');
            },
            
            renderConversations() {
                const container = document.getElementById('conversations-list');
                const conversations = (currentProject.conversations || []).reverse();
                
                if (conversations.length === 0) {
                    container.innerHTML = '<p class="text-zinc-400 text-center py-8">暂无对话记录</p>';
                    return;
                }
                
                container.innerHTML = conversations.map((conv, idx) => `
                    <details class="border border-zinc-200 dark:border-zinc-700 rounded-lg">
                        <summary class="px-4 py-3 cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800 rounded-lg">
                            <span class="font-medium">对话 ${conversations.length - idx}</span>
                            <span class="text-xs text-zinc-500 ml-2">${(conv.timestamp || '').substring(0, 19)}</span>
                        </summary>
                        <div class="px-4 py-3 space-y-3 border-t border-zinc-200 dark:border-zinc-700">
                            <div>
                                <p class="text-xs font-bold text-zinc-500 mb-1">System:</p>
                                <p class="text-sm text-zinc-600 dark:text-zinc-400">${conv.system || ''}</p>
                            </div>
                            <div>
                                <p class="text-xs font-bold text-zinc-500 mb-1">User:</p>
                                <p class="text-sm text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap">${(conv.user || '').substring(0, 500)}${(conv.user || '').length > 500 ? '...' : ''}</p>
                            </div>
                            <div>
                                <p class="text-xs font-bold text-zinc-500 mb-1">Assistant:</p>
                                <p class="text-sm text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap">${(conv.assistant || '').substring(0, 500)}${(conv.assistant || '').length > 500 ? '...' : ''}</p>
                            </div>
                        </div>
                    </details>
                `).join('');
            },
            
            extractCharacters(segments) {
                const chars = new Set();
                segments.forEach(seg => {
                    if (seg.js) {
                        seg.js.split(',').forEach(c => chars.add(c.trim()));
                    }
                });
                return Array.from(chars).sort();
            },
            
            extractScenes(segments) {
                const scenes = new Set();
                segments.forEach(seg => {
                    if (seg.local) scenes.add(seg.local);
                });
                return Array.from(scenes).sort();
            },
            
            showLoading() {
                document.getElementById('loading-overlay').classList.remove('hidden');
            },
            
            hideLoading() {
                document.getElementById('loading-overlay').classList.add('hidden');
            }
        };
// ==================== 画布辅助函数 ====================
function initCanvasPan() {
    if (isCanvasPanInitialized) {
        console.log('⚠️ 画布拖动已初始化，跳过');
        return;
    }
    
    const canvasContainer = document.querySelector('#tab-canvas .flex-1');
    if (!canvasContainer) {
        console.warn('⚠️ 画布容器未找到');
        return;
    }
    
    let startX, startY, startScrollLeft, startScrollTop;

    canvasContainer.addEventListener('mousedown', (e) => {
        if ((e.button === 1 || (e.button === 0 && e.shiftKey)) && e.target.id === 'workflow-nodes') {
            isCanvasPanning = true;
            canvasContainer.style.cursor = 'grabbing';
            
            startX = e.clientX;
            startY = e.clientY;
            startScrollLeft = canvasContainer.scrollLeft;
            startScrollTop = canvasContainer.scrollTop;
            
            e.preventDefault();
        }
    });

    window.addEventListener('mousemove', (e) => {
        if (!isCanvasPanning) return;
        
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        
        canvasContainer.scrollLeft = startScrollLeft - dx;
        canvasContainer.scrollTop = startScrollTop - dy;
    });

    window.addEventListener('mouseup', () => {
        if (isCanvasPanning) {
            isCanvasPanning = false;
            canvasContainer.style.cursor = '';
        }
    });
    
    canvasContainer.scrollLeft = (10000 - canvasContainer.clientWidth) / 2;
    canvasContainer.scrollTop = (10000 - canvasContainer.clientHeight) / 2;
    
    isCanvasPanInitialized = true;
    console.log('✅ 画布拖动已初始化');
}
function initHandles() {
    handleElements = {
        tl: document.getElementById('handle-tl'),
        tr: document.getElementById('handle-tr'),
        br: document.getElementById('handle-br'),
        bl: document.getElementById('handle-bl'),
        rot: document.getElementById('handle-rot')
    };
    
    if (!handleElements.tl) {
        console.warn('⚠️ 画布手柄元素未找到，跳过初始化');
        return;
    }
    
    ['tl', 'tr', 'br', 'bl'].forEach(key => {
        handleElements[key].dataset.handleType = key;
        handleElements[key].addEventListener('mousedown', onResizeHandleMouseDown);
    });
    
    handleElements.rot.addEventListener('mousedown', onRotateHandleMouseDown);
    document.addEventListener('mousemove', onHandleMouseMove);
    document.addEventListener('mouseup', onHandleMouseUp);
}

function updateHandlesPosition(layer) {
    if (!layer || !layer.el || !handleElements.tl) return;
    
    const layerCenterX = layer.x + (layer.width / 2);
    const layerCenterY = layer.y + (layer.height / 2);
    const halfW = (layer.width * layer.scale) / 2;
    const halfH = (layer.height * layer.scale) / 2;
    
    const corners = {
        tl: { x: -halfW, y: -halfH },
        tr: { x: halfW, y: -halfH },
        br: { x: halfW, y: halfH },
        bl: { x: -halfW, y: halfH },
        rot: { x: 0, y: -halfH - 24 }
    };
    
    const rad = layer.rotation * Math.PI / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    
    for (const key in handleElements) {
        if (handleElements[key]) {
            const point = corners[key];
            if (!point) continue;
            const rotatedX = point.x * cos - point.y * sin;
            const rotatedY = point.x * sin + point.y * cos;
            handleElements[key].style.left = `${layerCenterX + rotatedX}px`;
            handleElements[key].style.top = `${layerCenterY + rotatedY}px`;
            handleElements[key].style.display = (key === 'rot') ? 'flex' : 'block';
        }
    }
}

function hideHandles() {
    if (!handleElements.tl) return;
    for (const key in handleElements) {
        if (handleElements[key]) {
            handleElements[key].style.display = 'none';
        }
    }
}

function selectLayer(id) {
    if (selectedLayerId === id) return;
    
    if (selectedLayerId) {
        const oldLayer = getLayerById(selectedLayerId);
        if (oldLayer) {
            oldLayer.el?.classList.remove('selected');
            document.getElementById(`list-${oldLayer.id}`)?.classList.remove('bg-indigo-50', 'dark:bg-indigo-900/20', 'border-indigo-200', 'dark:border-indigo-700');
        }
    }
    
    hideHandles();
    selectedLayerId = id;
    const newLayer = getLayerById(id);
    
    if (newLayer) {
        newLayer.el.classList.add('selected');
        const listItem = document.getElementById(`list-${newLayer.id}`);
        if (listItem) listItem.classList.add('bg-indigo-50', 'dark:bg-indigo-900/20', 'border-indigo-200', 'dark:border-indigo-700');
        updateHandlesPosition(newLayer);
    } else {
        hideHandles();
    }
}

function deselectAll() {
    if (selectedLayerId) {
        const oldLayer = getLayerById(selectedLayerId);
        if (oldLayer) {
            oldLayer.el?.classList.remove('selected');
            document.getElementById(`list-${oldLayer.id}`)?.classList.remove('bg-indigo-50', 'dark:bg-indigo-900/20', 'border-indigo-200', 'dark:border-indigo-700');
        }
    }
    selectedLayerId = null;
    hideHandles();
}

function renderLayerList() {
    const layerList = document.getElementById('layer-list');
    const layerPlaceholder = document.getElementById('layer-placeholder');
    
    layerList.innerHTML = '';
    
    if (layers.length === 0) {
        layerList.appendChild(layerPlaceholder);
        return;
    }
    
    const sortedLayers = [...layers].sort((a, b) => a.zIndex - b.zIndex);
    [...sortedLayers].reverse().forEach(layer => {
        const item = document.createElement('div');
        item.id = `list-${layer.id}`;
        item.className = 'layer-item group flex items-center justify-between p-2 rounded-xl border border-transparent hover:bg-white hover:shadow-sm dark:hover:bg-zinc-800/50 transition-all duration-200 cursor-pointer';
        
        item.innerHTML = `
            <div class="flex items-center space-x-3 overflow-hidden">
                <div class="w-10 h-10 rounded-lg bg-zinc-100 dark:bg-zinc-800 bg-cover bg-center border border-zinc-200 dark:border-zinc-700 shadow-sm" style="background-image: url(${layer.src})"></div>
                <div class="flex flex-col">
                    <span class="text-xs font-semibold text-zinc-700 dark:text-zinc-200 truncate w-24">${layer.name}</span>
                    <span class="text-[10px] text-zinc-400 uppercase">${layer.type}</span>
                </div>
            </div>
            <div class="flex items-center space-x-1 opacity-0 group-hover:opacity-100 transition-opacity">
                <button data-id="${layer.id}" class="toggle-visibility p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors">
                    ${layer.isVisible ? `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"></path><circle cx="12" cy="12" r="3"></circle></svg>` : `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"></path><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"></path><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"></path><line x1="2" y1="2" x2="22" y2="22"></line></svg>`}
                </button>
                <button data-id="${layer.id}" class="delete-layer-btn p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/30 text-zinc-400 hover:text-red-500 transition-colors">
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                </button>
            </div>
        `;
        
        item.addEventListener('click', (e) => {
            if (e.target.closest('.toggle-visibility')) return;
            if (e.target.closest('.delete-layer-btn')) return;
            selectLayer(layer.id);
        });
        
        item.querySelector('.toggle-visibility').addEventListener('click', () => toggleLayerVisibility(layer.id));
        item.querySelector('.delete-layer-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            deleteLayer(layer.id);
        });
        
        layerList.appendChild(item);
    });
    
    if (selectedLayerId) {
        const selectedItem = document.getElementById(`list-${selectedLayerId}`);
        if (selectedItem) selectedItem.classList.add('bg-indigo-50', 'dark:bg-indigo-900/20', 'border-indigo-200', 'dark:border-indigo-700');
    }
}

function toggleLayerVisibility(id) {
    const layer = getLayerById(id);
    if (layer) {
        layer.isVisible = !layer.isVisible;
        layer.el.style.display = layer.isVisible ? 'block' : 'none';
        renderLayerList();
    }
}

function updateLayerStyle(layer) {
    if (!layer || !layer.el) return;
    layer.el.style.transformOrigin = 'center center';
    layer.el.style.transform = `translate(${layer.x}px, ${layer.y}px) rotate(${layer.rotation}deg) scale(${layer.scale})`;
    if (layer.id === selectedLayerId) updateHandlesPosition(layer);
}

function getLayerById(id) {
    return layers.find(l => l.id === id) || null;
}

function deleteLayer(id) {
    const layerToDelete = getLayerById(id);
    if (!layerToDelete) return;
    
    layerToDelete.el.remove();
    layers = layers.filter(l => l.id !== id);
    
    if (selectedLayerId === id) deselectAll();
    renderLayerList();
}

function onLayerMouseDown(e) {
    e.preventDefault();
    e.stopPropagation();
    
    const id = e.currentTarget.id;
    selectLayer(id);
    
    const layer = getLayerById(id);
    if (!layer) return;
    
    isDraggingLayer = true;
    const artboard = document.getElementById('artboard-container');
    artboardRect = artboard.getBoundingClientRect();
    
    dragOffsetX = e.clientX - artboardRect.left - layer.x;
    dragOffsetY = e.clientY - artboardRect.top - layer.y;
    
    document.addEventListener('mousemove', onLayerMouseMove);
    document.addEventListener('mouseup', onLayerMouseUp);
}

function onLayerMouseMove(e) {
    if (!isDraggingLayer || !selectedLayerId) return;
    
    const layer = getLayerById(selectedLayerId);
    if (!layer) return;
    
    const artboard = document.getElementById('artboard-container');
    artboardRect = artboard.getBoundingClientRect();
    
    let newX = e.clientX - artboardRect.left - dragOffsetX;
    let newY = e.clientY - artboardRect.top - dragOffsetY;
    
    layer.x = newX;
    layer.y = newY;
    updateLayerStyle(layer);
}

function onLayerMouseUp() {
    isDraggingLayer = false;
    document.removeEventListener('mousemove', onLayerMouseMove);
    document.removeEventListener('mouseup', onLayerMouseUp);
}

function onRotateHandleMouseDown(e) {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedLayerId) return;
    
    isRotating = true;
    const layer = getLayerById(selectedLayerId);
    const artboard = document.getElementById('artboard-container');
    artboardRect = artboard.getBoundingClientRect();
    
    const center = {
        x: layer.x + layer.width / 2,
        y: layer.y + layer.height / 2
    };
    
    const startAngle = Math.atan2(
        e.clientY - artboardRect.top - center.y,
        e.clientX - artboardRect.left - center.x
    );
    
    handleDragState = {
        layer,
        center,
        startAngle,
        startLayerRotation: layer.rotation
    };
}

function onResizeHandleMouseDown(e) {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedLayerId) return;
    
    isResizing = true;
    const layer = getLayerById(selectedLayerId);
    const artboard = document.getElementById('artboard-container');
    artboardRect = artboard.getBoundingClientRect();
    
    const center = {
        x: layer.x + layer.width / 2,
        y: layer.y + layer.height / 2
    };
    
    const startDistance = Math.hypot(
        e.clientX - artboardRect.left - center.x,
        e.clientY - artboardRect.top - center.y
    );
    
    const handleType = e.target.dataset.handleType;
    let originalDistance;
    
    if (handleType === 'tl' || handleType === 'tr' || handleType === 'br' || handleType === 'bl') {
        originalDistance = Math.hypot(layer.width / 2, layer.height / 2);
    } else {
        originalDistance = startDistance / layer.scale;
    }
    
    handleDragState = {
        layer,
        center,
        startDistance,
        startLayerScale: layer.scale,
        originalDistance,
        handleType
    };
}

function onHandleMouseMove(e) {
    if (!isRotating && !isResizing) return;
    
    e.preventDefault();
    e.stopPropagation();
    
    const { layer, center } = handleDragState;
    const artboard = document.getElementById('artboard-container');
    artboardRect = artboard.getBoundingClientRect();
    
    const mousePos = {
        x: e.clientX - artboardRect.left,
        y: e.clientY - artboardRect.top
    };
    
    if (isRotating) {
        const currentAngle = Math.atan2(
            mousePos.y - center.y,
            mousePos.x - center.x
        );
        const deltaAngle = currentAngle - handleDragState.startAngle;
        let newRotation = handleDragState.startLayerRotation + deltaAngle * (180 / Math.PI);
        layer.rotation = newRotation % 360;
        updateLayerStyle(layer);
    } else if (isResizing) {
        const currentDistance = Math.hypot(
            mousePos.x - center.x,
            mousePos.y - center.y
        );
        
        let scaleRatio = currentDistance / handleDragState.startDistance;
        let newScale = handleDragState.startLayerScale * scaleRatio;
        
        if (newScale < 0.05) newScale = 0.05;
        
        layer.scale = newScale;
        updateLayerStyle(layer);
        
        handleDragState.startDistance = currentDistance;
        handleDragState.startLayerScale = newScale;
    }
}

function onHandleMouseUp(e) {
    if (isRotating || isResizing) {
        e.preventDefault();
        e.stopPropagation();
    }
    isRotating = false;
    isResizing = false;
    handleDragState = {};
}