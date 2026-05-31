
let isCanvasPanInitialized = false;
let isGlobalListenersInitialized = false;
let isContextMenuInitialized = false; // ✅ 新增：右键菜单标记
let hasUnsavedChanges = false;
// ==================== 配置 ====================
const API_BASE_URL = 'http://localhost:5001/api';
const STATIC_BASE_URL = 'http://localhost:5001';  // 👈 新增
        // ==================== 全局状态 ====================
let currentProject = null;
let projects = [];

// ==================== 画布状态 ====================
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

// ==================== API 调用 (保持不变) ====================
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
    
    // 找到 API 对象的 generateScript 部分，替换为以下逻辑：
    generateScript(projectId, onProgress, onComplete, onError) {
        fetch(`${API_BASE_URL}/generate/script`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ project_id: projectId })
        }).then(response => {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = ""; // ✅ 缓冲区：处理被切断的 JSON 块

            function read() {
                reader.read().then(({ done, value }) => {
                    if (done) return;
                    
                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop(); // ✅ 保留未完成的行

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
                                
                                // 进度消息
                                if (data.step) onProgress(data);
                                
                                // ✅ 关键：如果 data 本身含有 segments，说明这就是完整项目对象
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
    }
};

// ==================== 画布辅助函数 ====================
function initHandles() {
    handleElements = {
        tl: document.getElementById('handle-tl'),
        tr: document.getElementById('handle-tr'),
        br: document.getElementById('handle-br'),
        bl: document.getElementById('handle-bl'),
        rot: document.getElementById('handle-rot')
    };
    
    // ✅ 添加检查：如果元素不存在就跳过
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

// ==================== 通用资源处理函数 ====================

/**
 * ✅ 通用函数：获取显示名称
 * @param {string} resourceType - 资源类型 ('character' 或 'scene')
 * @param {string} resourceId - 资源ID (如 'js1', 'local1')
 * @param {object} resourceData - 资源数据对象
 * @returns {string} 显示名称
 */
function getDisplayName(resourceType, resourceId, resourceData) {
    const data = resourceData || {};
    return data.name || resourceId;
}

/**
 * ✅ 通用函数：从分镜中提取资源列表
 * @param {array} segments - 分镜数组
 * @param {string} fieldName - 字段名 ('js' 或 'local')
 * @returns {array} 资源ID数组，已排序
 */
function extractResources(segments, fieldName) {
    const resources = new Set();
    segments.forEach(seg => {
        const value = seg[fieldName];
        if (value) {
            if (fieldName === 'js') {
                // 人物字段可能是逗号分隔
                value.split(',').forEach(item => {
                    const trimmed = item.trim();
                    if (trimmed && trimmed !== 'none' && trimmed !== '') {
                        resources.add(trimmed);
                    }
                });
            } else {
                // 场景字段是单个值
                const trimmed = value.trim();
                if (trimmed && trimmed !== 'none' && trimmed !== '') {
                    resources.add(trimmed);
                }
            }
        }
    });
    return Array.from(resources).sort();
}


function onLayerMouseMove(e) {
    if (!isDraggingLayer || !selectedLayerId) return;
    
    const layer = getLayerById(selectedLayerId);
    if (!layer) return;
    
    const artboard = document.getElementById('artboard-container');
    artboardRect = artboard.getBoundingClientRect();
    
    // ✅ 直接赋值，不限制边界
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

// ==================== UI 渲染 (保持之前的代码) ====================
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

// ==================== 事件处理 ====================

// Tab 切换
document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const tabName = btn.dataset.tab;
        
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        
        document.querySelectorAll('.tab-content').forEach(content => {
            content.classList.add('hidden');
            content.classList.remove('active');
        });
        
        const activeTab = document.getElementById(`tab-${tabName}`);
        activeTab.classList.remove('hidden');
        activeTab.classList.add('active');
        
        // 画布Tab初始化
        if (tabName === 'canvas') {
            setTimeout(() => {
                initGlobalListeners(); // ✅ 添加这行！
                initCanvasPan();
                initNodeContextMenu();
            }, 100);
        }
    });
});

// 子Tab 切换
document.querySelectorAll('.sub-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const subTabName = btn.dataset.subtab;
        
        document.querySelectorAll('.sub-tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        
        document.querySelectorAll('.sub-tab-content').forEach(content => {
            content.classList.add('hidden');
        });
        document.getElementById(`subtab-${subTabName}`).classList.remove('hidden');
    });
});

// 工程选择
document.getElementById('project-selector').addEventListener('change', async (e) => {
    const projectId = e.target.value;
    if (!projectId) return;
    
    try {
        UI.showLoading();
        
        // ✅ 1. 清空画布（不保留任何工作流）
        console.log('🔄 切换工程，清空画布...');
        nuclearClearWorkflow();
        
        await new Promise(resolve => setTimeout(resolve, 100));
        
        // ✅ 2. 加载工程数据（不加载工作流！）
        console.log(`📂 加载工程: ${projectId}`);
        currentProject = await API.getProject(projectId);
        UI.renderProject();
        
        // ✅ 3. 不自动加载工作流，保持空白画布
        console.log('✅ 工程已加载，画布保持空白');
        alert('工程已加载！\n\n你可以：\n1. 点击"生成工作流"从工程数据创建节点\n2. 点击"加载工作流"恢复之前的工作流');
        
    } catch (error) {
        alert('加载工程失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
});

// 新建工程
document.getElementById('new-project-btn').addEventListener('click', () => {
    document.getElementById('new-project-modal').classList.remove('hidden');
    document.getElementById('new-project-theme').value = '';
});

document.getElementById('cancel-new-project-btn').addEventListener('click', () => {
    document.getElementById('new-project-modal').classList.add('hidden');
});

document.getElementById('confirm-new-project-btn').addEventListener('click', async () => {
    const theme = document.getElementById('new-project-theme').value.trim();
    if (!theme) {
        alert('请输入主题');
        return;
    }
    
    try {
        UI.showLoading();
        currentProject = await API.createProject(theme);
        projects.unshift(currentProject);
        UI.renderProjectList();
        UI.renderProject();
        document.getElementById('new-project-modal').classList.add('hidden');
    } catch (error) {
        alert('创建工程失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
});

// 生成剧本
document.getElementById('generate-script-btn').addEventListener('click', () => {
    if (!currentProject) return;
    
    const progressContainer = document.getElementById('progress-container');
    const progressLabel = document.getElementById('progress-label');
    const progressPercent = document.getElementById('progress-percent');
    const progressBar = document.getElementById('progress-bar');
    const btn = document.getElementById('generate-script-btn');
    
    progressContainer.classList.remove('hidden');
    btn.disabled = true;
    
    API.generateScript(
        currentProject.id,
        (data) => {
            const percent = Math.round((data.step / 6) * 100);
            progressLabel.textContent = data.message;
            progressPercent.textContent = `${percent}%`;
            progressBar.style.width = `${percent}%`;
        },
        async (result) => {
            // ✅ 修复：正确处理各种返回格式
            console.log('📥 收到生成结果:', result);
            
            try {
                // 情况1：返回的是 project_id
                if (result && result.project_id) {
                    console.log('🔄 重新加载工程:', result.project_id);
                    currentProject = await API.getProject(result.project_id);
                }
                // 情况2：返回的是完整工程对象
                else if (result && result.id) {
                    console.log('✅ 直接使用返回的工程对象');
                    currentProject = result;
                }
                // 情况3：没有返回数据，重新加载当前工程
                else {
                    console.log('🔄 未收到数据，重新加载当前工程');
                    currentProject = await API.getProject(currentProject.id);
                }
                
                // 渲染项目
                UI.renderProject();

                nuclearClearWorkflow();

                // 延迟生成新工作流
                setTimeout(() => {
                    generateWorkflowFromBackend();
                }, 500);
                
                progressContainer.classList.add('hidden');
                btn.disabled = false;
                alert('✅ 剧本生成完成！工作流节点已自动创建');
                
            } catch (error) {
                console.error('❌ 处理生成结果失败:', error);
                alert('生成完成但处理数据失败: ' + error.message);
                progressContainer.classList.add('hidden');
                btn.disabled = false;
            }
        },
        (error) => {
            console.error('❌ 生成失败:', error);
            alert('❌ 生成失败: ' + error);
            progressContainer.classList.add('hidden');
            btn.disabled = false;
        }
    );
});

// 保存设置
document.getElementById('save-settings-btn').addEventListener('click', async () => {
    if (!currentProject) return;
    
    const settings = {
        model: document.getElementById('model-select').value,
        character_size: document.getElementById('char-size-select').value,
        scene_size: document.getElementById('scene-size-select').value,
        storyboard_size: document.getElementById('story-size-select').value
    };
    
    try {
        UI.showLoading();
        currentProject.one_click_settings = settings;
        await API.updateProject(currentProject.id, { one_click_settings: settings });
        alert('✅ 设置已保存');
    } catch (error) {
        alert('保存失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
});

// 一键生成
document.getElementById('generate-simple-btn').addEventListener('click', () => {
    if (!currentProject) return;
    startBatchGeneration('simple');
});

document.getElementById('generate-advanced-btn').addEventListener('click', () => {
    if (!currentProject) return;
    startBatchGeneration('advanced');
});

function startBatchGeneration(mode) {
    const progressContainer = document.getElementById('batch-progress-container');
    const progressLabel = document.getElementById('batch-progress-label');
    const progressPercent = document.getElementById('batch-progress-percent');
    const progressBar = document.getElementById('batch-progress-bar');
    
    progressContainer.classList.remove('hidden');
    document.getElementById('generate-simple-btn').disabled = true;
    document.getElementById('generate-advanced-btn').disabled = true;
    
    API.generateBatch(
        currentProject.id,
        mode,
        (data) => {
            progressLabel.textContent = data.message;
            progressPercent.textContent = `${data.progress}%`;
            progressBar.style.width = `${data.progress}%`;
        },
        async (project) => {
            if (project) {
                currentProject = project;
                UI.renderProject();
            }
            progressContainer.classList.add('hidden');
            document.getElementById('generate-simple-btn').disabled = false;
            document.getElementById('generate-advanced-btn').disabled = false;
            alert('✅ 一键生成完成！');
        },
        (error) => {
            alert('❌ 生成失败: ' + error);
            progressContainer.classList.add('hidden');
            document.getElementById('generate-simple-btn').disabled = false;
            document.getElementById('generate-advanced-btn').disabled = false;
        }
    );
}

// 设置
document.getElementById('settings-btn').addEventListener('click', () => {
    document.getElementById('settings-modal').classList.remove('hidden');
});

document.getElementById('cancel-settings-btn').addEventListener('click', () => {
    document.getElementById('settings-modal').classList.add('hidden');
});

document.getElementById('confirm-settings-btn').addEventListener('click', async () => {
    const provider = document.getElementById('llm-provider-select').value;
    
    try {
        UI.showLoading();
        await API.updateLLMProvider(provider);
        document.getElementById('settings-modal').classList.add('hidden');
        alert(`✅ 已切换到 ${provider}`);
    } catch (error) {
        alert('切换失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
});
// ==================== 工作流系统 ====================
// ==================== 工作流系统（完整版）====================


let tempWorkflowData = {
    nodes: {},
    connections: []
};
let savedWorkflowData = null;  // 已保存的快照

let workflowNodeCounter = 0;
let selectedWorkflowNode = null;
let isDraggingWorkflowNode = false;
let workflowDragOffset = { x: 0, y: 0 };
let isConnectingWorkflow = false;
let workflowConnectStart = null;

let selectedConnection = null;
let draggingImage = null;
let dragSourceNodeId = null;
let dragIndicator = null;

// ==================== 尺寸映射表 ====================
const SIZE_MAPPING = {
    "1:1": {
        grs: "1:1",
        "yunwu-gemini": "1:1",
        "yunwu-mj": null
    },
    "16:9": {
        grs: "3:2",           // ⚠️ GRS 不支持 16:9，映射为 3:2
        "yunwu-gemini": "16:9",
        "yunwu-mj": null
    },
    "9:16": {
        grs: "2:3",           // ⚠️ GRS 不支持 9:16，映射为 2:3
        "yunwu-gemini": "9:16",
        "yunwu-mj": null
    },
    "2:3": {
        grs: "2:3",
        "yunwu-gemini": "9:16", // ⚠️ Banana 不支持 2:3，映射为 9:16
        "yunwu-mj": null
    },
    "3:2": {
        grs: "3:2",
        "yunwu-gemini": "16:9", // ⚠️ Banana 不支持 3:2，映射为 16:9
        "yunwu-mj": null
    }
};

// ==================== 节点类型定义 ====================
// 节点类型定义
const WORKFLOW_NODE_TYPES = {
    text: {
        name: '📝 文本',
        color: '#4f46e5',
        inputs: [],
        outputs: ['text'],
        render: (node) => `
            <textarea 
                placeholder="输入提示词..." 
                class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white resize-none"
                rows="3"
                oninput="updateNodeData('${node.id}', 'value', this.value)"
            >${node.data.value || ''}</textarea>
        `
    },
    size: {
        name: '📐 尺寸',
        color: '#10b981',
        inputs: [],
        outputs: ['size'],
        render: (node) => {
            const mode = node.config.sizeMode || 'preset';  // preset | custom
            
            return `
                <div style="display: flex; flex-direction: column; gap: 6px;">
                    <!-- 模式切换 -->
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px;">
                        <button onclick="updateNodeConfig('${node.id}', 'sizeMode', 'preset')" style="
                            padding: 4px;
                            background: ${mode === 'preset' ? '#10b981' : '#3f3f46'};
                            color: white;
                            border: none;
                            border-radius: 4px;
                            font-size: 10px;
                            cursor: pointer;
                        ">预设</button>
                        <button onclick="updateNodeConfig('${node.id}', 'sizeMode', 'custom')" style="
                            padding: 4px;
                            background: ${mode === 'custom' ? '#10b981' : '#3f3f46'};
                            color: white;
                            border: none;
                            border-radius: 4px;
                            font-size: 10px;
                            cursor: pointer;
                        ">自定义</button>
                    </div>
                    
                    ${mode === 'preset' ? `
                        <!-- 预设尺寸 -->
                        <select 
                            class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                            onchange="updateNodeData('${node.id}', 'value', this.value)"
                        >
                            <option value="1:1" ${node.data.value === '1:1' ? 'selected' : ''}>1:1 正方形</option>
                            <option value="16:9" ${node.data.value === '16:9' ? 'selected' : ''}>16:9 横屏宽</option>
                            <option value="9:16" ${node.data.value === '9:16' ? 'selected' : ''}>9:16 竖屏高</option>
                            <option value="2:3" ${node.data.value === '2:3' ? 'selected' : ''}>2:3 竖屏窄</option>
                            <option value="3:2" ${node.data.value === '3:2' ? 'selected' : ''}>3:2 横屏窄</option>
                        </select>
                    ` : `
                        <!-- 自定义尺寸 -->
                        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px;">
                            <input type="number" placeholder="宽" value="${node.config.customWidth || 1024}" 
                                class="px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                                oninput="updateCustomSize('${node.id}')"/>
                            <input type="number" placeholder="高" value="${node.config.customHeight || 1024}" 
                                class="px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                                oninput="updateCustomSize('${node.id}')"/>
                        </div>
                    `}
                </div>
            `;
        }
    },
    imageInput: {
        name: '🖼️ 图像输入',
        color: '#ec4899',
        inputs: [],
        outputs: ['image'],
        render: (node) => {
            return `
                <div>
                    <!-- 隐藏的文件输入 -->
                    <input 
                        type="file" 
                        id="${node.id}-upload" 
                        accept="image/*" 
                        style="display: none;"
                        onchange="uploadToNode('${node.id}', event)"
                    />
                    
                    <!-- 上传按钮 -->
                    ${!node.data.image ? `
                        <button 
                            onclick="document.getElementById('${node.id}-upload').click()"
                            ondrop="handleNodeDrop(event, '${node.id}')"
                            ondragover="event.preventDefault(); event.currentTarget.style.borderColor='#10b981'"
                            ondragleave="event.currentTarget.style.borderColor='#52525b'"
                            style="
                                width: 100%;
                                padding: 40px 20px;
                                background: #18181b;
                                border: 2px dashed #52525b;
                                border-radius: 8px;
                                color: #71717a;
                                cursor: pointer;
                                transition: all 0.2s;
                            "
                            onmouseover="this.style.borderColor='#6366f1'; this.style.color='#a5b4fc'"
                            onmouseout="this.style.borderColor='#52525b'; this.style.color='#71717a'"
                        >
                            <div style="font-size: 32px; margin-bottom: 8px;">📤</div>
                            <div style="font-size: 12px;">点击或拖拽上传</div>
                        </button>
                    ` : ''}
                    
                    <!-- 图片预览 -->
                    <div id="${node.id}-image-container">
                        ${renderNodeImage(node, '150px')}
                    </div>
                </div>
            `;
        }
    },
    image: {
        name: '🎨 图像生成',
        color: '#f59e0b',
        inputs: ['text', 'size', 'reference'],
        outputs: ['image'],
        render: (node) => {
            const refConnections = tempWorkflowData.connections.filter(
                c => c.to.node === node.id && c.to.port === 'reference'
            );
            
            const currentModel = node.config.model || 'sora-image';
            const imageSize = node.config.imageSize || '2K';
            const isChecked = node.selected ? 'checked' : '';

            let html = `<div style="display: flex; flex-direction: column; gap: 8px;">`;

            // 1. 运行勾选
            html += `
                <div style="display: flex; align-items: center; gap: 8px;">
                    <input type="checkbox" ${isChecked} onchange="toggleNodeSelection('${node.id}', this.checked)" style="width: 16px; height: 16px; cursor: pointer;"/>
                    <span style="color: #a1a1aa; font-size: 12px;">勾选以运行</span>
                </div>`;

            // 2. 模型选择
            html += `
                <select class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white" 
                        onchange="updateNodeConfig('${node.id}', 'model', this.value)">
                    <optgroup label="📸 标准模型">
                        <option value="sora-image" ${currentModel === 'sora-image' ? 'selected' : ''}>Sora Image</option>
                        <option value="gpt-image-1.5" ${currentModel === 'gpt-image-1.5' ? 'selected' : ''}>GPT Image 1.5</option>
                    </optgroup>
                    <optgroup label="🍌 香蕉模型">
                        <option value="nano-banana-fast" ${currentModel === 'nano-banana-fast' ? 'selected' : ''}>Banana Fast ⚡</option>
                        <option value="nano-banana" ${currentModel === 'nano-banana' ? 'selected' : ''}>Banana 标准版</option>
                        <option value="nano-banana-pro" ${currentModel === 'nano-banana-pro' ? 'selected' : ''}>Banana Pro 🌟</option>
                    </optgroup>
                </select>`;

            // 3. ✅ 分辨率选择（只有 Banana Pro 显示）
            if (currentModel === 'nano-banana-pro') {
                html += `
                    <div style="
                        background: rgba(139, 92, 246, 0.1);
                        border: 1px solid rgba(139, 92, 246, 0.3);
                        border-radius: 6px;
                        padding: 8px;
                        font-size: 11px;
                        color: #c4b5fd;
                        font-weight: 600;
                    ">
                        ✨ 分辨率: 2K (固定)
                    </div>`;
            }
            
            // 4. 参考图提示
            if (refConnections.length > 0) {
                html += `<div style="background: rgba(79,70,229,0.1); border: 1px solid rgba(79,70,229,0.3); border-radius: 6px; padding: 6px; font-size: 11px; color: #a5b4fc;">📎 ${refConnections.length} 个参考图</div>`;
            }

            // 5. 图片预览
            html += `<div style="border-top: 1px solid #3f3f46; padding-top: 8px;">`;
            html += renderNodeImage(node, '150px');
            html += `</div></div>`;

            return html;
        }
    },

    // ==================== 新增：MJ 专用节点 ====================
    'mj-imagine': {
        name: '🎨 MJ 生成',
        color: '#8b5cf6',
        inputs: ['text', 'reference'],
        outputs: ['image'],
        render: (node) => {
            const refConnections = tempWorkflowData.connections.filter(
                c => c.to.node === node.id && c.to.port === 'reference'
            );
            
            const currentModel = node.config.model || 'midjourney';  // ⚠️ 检查这个默认值
            const mjAction = node.config.mjAction || 'imagine';
            const isChecked = node.selected ? 'checked' : '';

            console.log(`[渲染] ${node.id} 当前模型: ${currentModel}`);  // ✅ 添加调试

            let html = `<div style="display: flex; flex-direction: column; gap: 8px;">`;

            // 勾选
            html += `
                <div style="display: flex; align-items: center; gap: 8px;">
                    <input type="checkbox" ${isChecked} onchange="toggleNodeSelection('${node.id}', this.checked)" style="width: 16px; height: 16px; cursor: pointer;"/>
                    <span style="color: #a1a1aa; font-size: 12px;">勾选以运行</span>
                </div>`;

            // ✅ 关键：检查这里的 select 选项
            html += `
                <select class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white" 
                        onchange="updateNodeConfig('${node.id}', 'model', this.value)">
                    <option value="midjourney" ${currentModel === 'midjourney' ? 'selected' : ''}>🎨 Midjourney</option>
                    <option value="niji" ${currentModel === 'niji' ? 'selected' : ''}>🎌 Niji</option>
                </select>`;

            // 操作
            html += `
                <select class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white" 
                        onchange="updateNodeConfig('${node.id}', 'mjAction', this.value)">
                    <option value="imagine" ${mjAction === 'imagine' ? 'selected' : ''}>🎨 文生图/图生图</option>
                    <option value="blend" ${mjAction === 'blend' ? 'selected' : ''}>🔀 混合图片</option>
                    <option value="describe" ${mjAction === 'describe' ? 'selected' : ''}>📝 图生文</option>
                </select>`;

            // 提示
            if (mjAction === 'blend' && refConnections.length < 2) {
                html += `<div style="background: rgba(239,68,68,0.15); border: 1px solid #ef4444; border-radius: 6px; padding: 6px; font-size: 11px; color: #ef4444;">⚠️ 需要 2+ 张参考图</div>`;
            } else if (mjAction === 'describe' && refConnections.length === 0) {
                html += `<div style="background: rgba(239,68,68,0.15); border: 1px solid #ef4444; border-radius: 6px; padding: 6px; font-size: 11px; color: #ef4444;">⚠️ 需要 1 张参考图</div>`;
            } else if (refConnections.length > 0) {
                html += `<div style="background: rgba(139,92,246,0.1); border: 1px solid rgba(139,92,246,0.3); border-radius: 6px; padding: 6px; font-size: 11px; color: #c4b5fd;">📎 ${refConnections.length} 个参考图</div>`;
            }

            // 图片
            html += `<div style="border-top: 1px solid #3f3f46; padding-top: 8px;">`;
            html += renderNodeImage(node, '150px');
            html += `</div></div>`;

            return html;
        }
    },

    'mj-action': {
        name: '🎛️ MJ 操作',
        color: '#ec4899',
        inputs: [],
        outputs: ['image'],
        render: (node) => {
            const currentModel = node.config.model || 'midjourney';
            const mjAction = node.config.mjAction || 'upsample';
            const taskId = node.config.taskId || '';
            const buttonIndex = node.config.buttonIndex || 1;
            const isChecked = node.selected ? 'checked' : '';

            let html = `<div style="display: flex; flex-direction: column; gap: 8px;">`;

            // 勾选
            html += `
                <div style="display: flex; align-items: center; gap: 8px;">
                    <input type="checkbox" ${isChecked} onchange="toggleNodeSelection('${node.id}', this.checked)" style="width: 16px; height: 16px; cursor: pointer;"/>
                    <span style="color: #a1a1aa; font-size: 12px;">勾选以运行</span>
                </div>`;

            // 模型
            html += `
                <select class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white" 
                        onchange="updateNodeConfig('${node.id}', 'model', this.value)">
                    <option value="midjourney" ${currentModel === 'midjourney' ? 'selected' : ''}>🎨 Midjourney</option>
                    <option value="niji" ${currentModel === 'niji' ? 'selected' : ''}>🎌 Niji</option>
                </select>`;

            // 操作
            html += `
                <select class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white" 
                        onchange="updateNodeConfig('${node.id}', 'mjAction', this.value)">
                    <option value="upsample" ${mjAction === 'upsample' ? 'selected' : ''}>🔍 放大</option>
                    <option value="variation" ${mjAction === 'variation' ? 'selected' : ''}>🎲 变体</option>
                    <option value="reroll" ${mjAction === 'reroll' ? 'selected' : ''}>🔄 重新生成</option>
                </select>`;

            // Task ID
            if (mjAction !== 'reroll') {
                html += `
                    <div style="position: relative;">
                        <input type="text" 
                            placeholder="拖拽 MJ 图片自动填充..." 
                            value="${taskId}" 
                            class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                            readonly
                            style="font-family: monospace; font-size: 10px; padding-right: 30px;"/>
                        ${taskId ? `<div style="position: absolute; right: 8px; top: 50%; transform: translateY(-50%); color: #10b981; font-size: 16px;">✅</div>` : ''}
                    </div>`;
            } else {
                html += `
                    <input type="text" placeholder="拖拽 MJ 图片..." value="${taskId}" 
                        class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                        readonly style="font-family: monospace; font-size: 10px;"/>`;
            }

            // ✅ 修复：在使用前定义 labels
            if (mjAction === 'upsample' || mjAction === 'variation') {
                const labels = mjAction === 'upsample' ? ['U1', 'U2', 'U3', 'U4'] : ['V1', 'V2', 'V3', 'V4'];
                
                html += `<div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px;">`;
                labels.forEach((label, idx) => {
                    const selected = buttonIndex === (idx + 1);
                    html += `
                        <button 
                            onclick="updateNodeConfig('${node.id}', 'buttonIndex', ${idx + 1}); event.target.blur();"
                            style="
                                padding: 8px;
                                background: ${selected ? '#ec4899' : '#3f3f46'};
                                color: white;
                                border: 2px solid ${selected ? '#f472b6' : '#52525b'};
                                border-radius: 6px;
                                font-size: 13px;
                                font-weight: 700;
                                cursor: pointer;
                            "
                            onmouseover="if (!${selected}) { this.style.background='#52525b'; }"
                            onmouseout="if (!${selected}) { this.style.background='#3f3f46'; }"
                        >
                            ${label}
                        </button>`;
                });
                html += `</div>`;
                
                // ✅ 状态提示（在 labels 定义之后）
                if (!taskId) {
                    html += `<div style="background: rgba(239,68,68,0.15); border: 1px solid #ef4444; border-radius: 6px; padding: 8px; font-size: 11px; color: #ef4444;">
                        <div style="font-weight: 600;">⚠️ 缺少任务 ID</div>
                        <div style="opacity: 0.8; margin-top: 4px;">从 MJ 生成节点拖拽图片到这里</div>
                    </div>`;
                } else {
                    const actionName = mjAction === 'upsample' ? '放大' : '变体';
                    const btnLabel = labels[buttonIndex - 1];  // ✅ 现在 labels 已定义
                    html += `<div style="background: rgba(16,185,129,0.15); border: 1px solid #10b981; border-radius: 6px; padding: 6px; font-size: 11px; color: #10b981;">
                        ✅ ${actionName} ${btnLabel}
                    </div>`;
                }
            } else {
                // ✅ reroll 模式的状态提示
                if (!taskId) {
                    html += `<div style="background: rgba(239,68,68,0.15); border: 1px solid #ef4444; border-radius: 6px; padding: 8px; font-size: 11px; color: #ef4444;">
                        <div style="font-weight: 600;">⚠️ 缺少任务 ID</div>
                        <div style="opacity: 0.8; margin-top: 4px;">从 MJ 生成节点拖拽图片到这里</div>
                    </div>`;
                } else {
                    html += `<div style="background: rgba(16,185,129,0.15); border: 1px solid #10b981; border-radius: 6px; padding: 6px; font-size: 11px; color: #10b981;">
                        ✅ 重新生成
                    </div>`;
                }
            }

            // 图片
            html += `<div style="border-top: 1px solid #3f3f46; padding-top: 8px;">`;
            html += renderNodeImage(node, '150px');
            html += `</div></div>`;

            return html;
        }
    },
    'grid-split': {
        name: '🔲 宫格切分',
        color: '#f59e0b',
        inputs: [],
        outputs: [],
        render: (node) => {
            const gridType = node.config.gridType || null;
            const sourceImage = node.data.sourceImage || null;
            const splitResults = node.data.splitResults || [];
            const n = gridType ? Math.sqrt(gridType) : 0;
            
            let html = `<div style="display: flex; flex-direction: column; gap: 12px;">`;
            
            // 上方：接收图片区域
            html += `
                <div 
                    id="${node.id}-drop-zone"
                    style="
                        width: 100%;
                        height: 150px;
                        border: 2px dashed ${sourceImage ? '#10b981' : '#52525b'};
                        border-radius: 8px;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        background: ${sourceImage ? '#18181b' : '#09090b'};
                        overflow: hidden;
                        position: relative;
                    "
                >
                    ${sourceImage ? `
                        <img src="${sourceImage}" style="max-width: 100%; max-height: 100%; object-fit: contain;"/>
                    ` : `
                        <div style="text-align: center; color: #71717a;">
                            <div style="font-size: 32px;">📷</div>
                            <div style="font-size: 11px; margin-top: 4px;">拖入 1:1 图片</div>
                        </div>
                    `}
                </div>`;
            
            // 宫格选择
            html += `<div style="display: flex; gap: 6px;">`;
            [4, 9, 16].forEach(type => {
                const selected = gridType === type;
                html += `
                    <button 
                        onclick="updateNodeConfig('${node.id}', 'gridType', ${type})"
                        style="
                            flex: 1;
                            padding: 8px 0;
                            background: ${selected ? '#f59e0b' : '#3f3f46'};
                            color: white;
                            border: 2px solid ${selected ? '#fb923c' : '#52525b'};
                            border-radius: 6px;
                            font-size: 12px;
                            font-weight: 600;
                            cursor: pointer;
                        "
                    >${type}宫格</button>`;
            });
            html += `</div>`;
            
            // 切分按钮
            const canSplit = sourceImage && gridType;
            html += `
                <button 
                    onclick="${canSplit ? `splitGridImage('${node.id}')` : ''}"
                    style="
                        width: 100%;
                        padding: 10px;
                        background: ${canSplit ? '#10b981' : '#3f3f46'};
                        color: ${canSplit ? 'white' : '#71717a'};
                        border: none;
                        border-radius: 6px;
                        font-size: 13px;
                        font-weight: 600;
                        cursor: ${canSplit ? 'pointer' : 'not-allowed'};
                    "
                >▶ 切分</button>`;
            
            // 下方：切分结果
            // 下方：切分结果
            if (splitResults.length > 0) {
                html += `
                    <div style="
                        display: grid;
                        grid-template-columns: repeat(${n}, 1fr);
                        gap: 4px;
                        padding: 8px;
                        background: #18181b;
                        border-radius: 8px;
                        border: 1px solid #3f3f46;
                    ">`;
                
                splitResults.forEach(img => {
                    html += `
                        <div style="
                            position: relative;
                            padding-top: 100%;
                            cursor: grab;
                            border-radius: 4px;
                            overflow: hidden;
                            border: 1px solid #52525b;
                        "
                        onmouseover="this.style.borderColor='#10b981'; this.querySelector('.grid-preview-btn').style.opacity='1'"
                        onmouseout="this.style.borderColor='#52525b'; this.querySelector('.grid-preview-btn').style.opacity='0'"
                        title="双击拖拽到其他节点"
                        >
                            <img 
                                src="${img.url}" 
                                ondblclick="startImageDrag(event, '${node.id}', ${img.index})"
                                style="
                                    position: absolute;
                                    top: 0;
                                    left: 0;
                                    width: 100%;
                                    height: 100%;
                                    object-fit: cover;
                                "
                            />
                            
                            <!-- 放大镜按钮 -->
                            <button 
                                class="grid-preview-btn"
                                onclick="event.stopPropagation(); showImagePreview('${img.url}')"
                                style="
                                    position: absolute;
                                    top: 4px;
                                    right: 4px;
                                    background: rgba(0,0,0,0.8);
                                    color: white;
                                    border: none;
                                    padding: 4px 6px;
                                    border-radius: 3px;
                                    font-size: 10px;
                                    cursor: pointer;
                                    opacity: 0;
                                    transition: opacity 0.2s;
                                    z-index: 10;
                                "
                            >🔍</button>
                            
                            <!-- 索引标签 -->
                            <div style="
                                position: absolute;
                                bottom: 2px;
                                right: 2px;
                                background: rgba(0,0,0,0.8);
                                color: white;
                                font-size: 9px;
                                padding: 2px 4px;
                                border-radius: 2px;
                                pointer-events: none;
                            ">${img.index}</div>
                        </div>`;
                });
                
                html += `</div>`;
            }
            
            html += `</div>`;
            return html;
        }
    },
    'cf-image': {
        name: '☁️ CF 图片',
        color: '#06b6d4',
        inputs: ['text', 'size'],  // ✅ 添加输入端口
        outputs: ['image'],
        render: (node) => {
            const mode = node.config.mode || 't2i';
            const sourceImage = node.data.sourceImage || null;
            const isChecked = node.selected ? 'checked' : '';
            
            // ✅ 检查是否有连接
            const hasTextConn = tempWorkflowData.connections.some(
                c => c.to.node === node.id && c.to.port === 'text'
            );
            const hasSizeConn = tempWorkflowData.connections.some(
                c => c.to.node === node.id && c.to.port === 'size'
            );
            
            return `
                <div style="display: flex; flex-direction: column; gap: 8px;">
                    <!-- 勾选 -->
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <input type="checkbox" ${isChecked} onchange="toggleNodeSelection('${node.id}', this.checked)" style="width: 16px; height: 16px; cursor: pointer;"/>
                        <span style="color: #a1a1aa; font-size: 12px;">勾选以运行</span>
                    </div>
                    
                    <!-- 模式切换 -->
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px;">
                        <button onclick="updateNodeConfig('${node.id}', 'mode', 't2i')" style="
                            padding: 6px;
                            background: ${mode === 't2i' ? '#06b6d4' : '#3f3f46'};
                            color: white;
                            border: none;
                            border-radius: 4px;
                            font-size: 11px;
                            cursor: pointer;
                        ">📝 文生图</button>
                        <button onclick="updateNodeConfig('${node.id}', 'mode', 'i2i')" style="
                            padding: 6px;
                            background: ${mode === 'i2i' ? '#06b6d4' : '#3f3f46'};
                            color: white;
                            border: none;
                            border-radius: 4px;
                            font-size: 11px;
                            cursor: pointer;
                        ">🖼️ 图生图</button>
                    </div>
                    
                    ${mode === 'i2i' ? `
                        <!-- 输入图片区域 -->
                        <div style="
                            width: 100%;
                            height: 100px;
                            border: 2px dashed ${sourceImage ? '#06b6d4' : '#52525b'};
                            border-radius: 8px;
                            display: flex;
                            align-items: center;
                            justify-content: center;
                            background: ${sourceImage ? '#18181b' : '#09090b'};
                            overflow: hidden;
                        ">
                            ${sourceImage ? `
                                <img src="${sourceImage}" style="max-width: 100%; max-height: 100%; object-fit: contain;"/>
                            ` : `
                                <div style="text-align: center; color: #71717a; font-size: 11px;">拖入图片</div>
                            `}
                        </div>
                    ` : ''}
                    
                    ${!hasTextConn ? `
                        <!-- 提示词（无连接时显示） -->
                        <textarea 
                            placeholder="输入提示词..." 
                            class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white resize-none"
                            rows="2"
                            oninput="updateNodeData('${node.id}', 'prompt', this.value)"
                        >${node.data.prompt || ''}</textarea>
                    ` : `
                        <div style="background: rgba(6,182,212,0.1); border: 1px solid rgba(6,182,212,0.3); border-radius: 6px; padding: 6px; font-size: 11px; color: #06b6d4;">
                            📝 已连接提示词节点
                        </div>
                    `}
                    
                    ${!hasSizeConn ? `
                        <!-- 尺寸（无连接时显示） -->
                        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px;">
                            <input type="number" placeholder="宽" value="${node.config.width || 720}" 
                                class="px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                                oninput="updateNodeConfig('${node.id}', 'width', parseInt(this.value))"/>
                            <input type="number" placeholder="高" value="${node.config.height || 1280}" 
                                class="px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                                oninput="updateNodeConfig('${node.id}', 'height', parseInt(this.value))"/>
                        </div>
                    ` : `
                        <div style="background: rgba(16,185,129,0.1); border: 1px solid rgba(16,185,129,0.3); border-radius: 6px; padding: 6px; font-size: 11px; color: #10b981;">
                            📐 已连接尺寸节点
                        </div>
                    `}
                    
                    <!-- 输出图片 -->
                    <div style="border-top: 1px solid #3f3f46; padding-top: 8px;">
                        ${renderNodeImage(node, '150px')}
                    </div>
                </div>
            `;
        }
    },

    'cf-video': {
        name: '☁️ CF 视频',
        color: '#8b5cf6',
        inputs: ['text'],  // ✅ 添加文本输入端口
        outputs: ['video'],
        render: (node) => {
            const sourceImage = node.data.sourceImage || null;
            const isChecked = node.selected ? 'checked' : '';
            
            // ✅ 检查是否有连接
            const hasTextConn = tempWorkflowData.connections.some(
                c => c.to.node === node.id && c.to.port === 'text'
            );
            
            return `
                <div style="display: flex; flex-direction: column; gap: 8px;">
                    <!-- 勾选 -->
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <input type="checkbox" ${isChecked} onchange="toggleNodeSelection('${node.id}', this.checked)" style="width: 16px; height: 16px; cursor: pointer;"/>
                        <span style="color: #a1a1aa; font-size: 12px;">勾选以运行</span>
                    </div>
                    
                    <!-- 输入图片 -->
                    <div style="
                        width: 100%;
                        height: 120px;
                        border: 2px dashed ${sourceImage ? '#8b5cf6' : '#52525b'};
                        border-radius: 8px;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        background: ${sourceImage ? '#18181b' : '#09090b'};
                        overflow: hidden;
                    ">
                        ${sourceImage ? `
                            <img src="${sourceImage}" style="max-width: 100%; max-height: 100%; object-fit: contain;"/>
                        ` : `
                            <div style="text-align: center; color: #71717a; font-size: 11px;">拖入图片</div>
                        `}
                    </div>
                    
                    ${!hasTextConn ? `
                        <!-- 提示词（无连接时显示） -->
                        <textarea 
                            placeholder="输入运动提示词..." 
                            class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white resize-none"
                            rows="2"
                            oninput="updateNodeData('${node.id}', 'prompt', this.value)"
                        >${node.data.prompt || ''}</textarea>
                    ` : `
                        <div style="background: rgba(139,92,246,0.1); border: 1px solid rgba(139,92,246,0.3); border-radius: 6px; padding: 6px; font-size: 11px; color: #c4b5fd;">
                            📝 已连接提示词节点
                        </div>
                    `}
                    
                    <!-- 参数 -->
                    <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 4px; font-size: 11px;">
                        <div>
                            <label style="color: #71717a;">帧数</label>
                            <input type="number" value="${node.config.frames || 3}" min="1" max="10"
                                class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                                oninput="updateNodeConfig('${node.id}', 'frames', parseInt(this.value))"/>
                        </div>
                        <div>
                            <label style="color: #71717a;">分辨率</label>
                            <input type="number" value="${node.config.resolution || 1024}" step="64"
                                class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                                oninput="updateNodeConfig('${node.id}', 'resolution', parseInt(this.value))"/>
                        </div>
                        <div>
                            <label style="color: #71717a;">帧率</label>
                            <input type="number" value="${node.config.fps || 30}" min="15" max="60"
                                class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                                oninput="updateNodeConfig('${node.id}', 'fps', parseInt(this.value))"/>
                        </div>
                    </div>
                    
                    <!-- 输出视频 -->
                    <div style="border-top: 1px solid #3f3f46; padding-top: 8px;">
                        ${node.data.video ? `
                            <video src="${node.data.video}" controls class="w-full rounded" style="max-height: 150px;"></video>
                            <div style="display: flex; gap: 4px; margin-top: 4px;">
                                <button onclick="event.stopPropagation(); window.open('${node.data.video}', '_blank')" 
                                    style="flex: 1; background: #8b5cf6; color: white; padding: 6px; border-radius: 4px; font-size: 11px; border: none; cursor: pointer;">
                                    🔍 新窗口播放
                                </button>
                                <button onclick="event.stopPropagation(); downloadVideo('${node.data.video}')" 
                                    style="flex: 1; background: #10b981; color: white; padding: 6px; border-radius: 4px; font-size: 11px; border: none; cursor: pointer;">
                                    💾 下载
                                </button>
                            </div>
                        ` : `
                            <div style="padding: 20px; text-align: center; background: #18181b; border-radius: 6px; border: 2px dashed #3f3f46;">
                                <div class="text-xs text-zinc-400">等待视频...</div>
                            </div>
                        `}
                    </div>
                </div>
            `;
        }
    },
    'comfyui-upscale': {
        name: '🔍 图片放大',
        color: '#14b8a6',
        inputs: [],
        outputs: ['image'],
        render: (node) => {
            const sourceImage = node.data.sourceImage || null;
            const isChecked = node.selected ? 'checked' : '';
            const mode = node.config.upscaleMode || 'local';  // local | cloud
            
            return `
                <div style="display: flex; flex-direction: column; gap: 8px;">
                    <!-- 勾选 -->
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <input type="checkbox" ${isChecked} onchange="toggleNodeSelection('${node.id}', this.checked)" style="width: 16px; height: 16px; cursor: pointer;"/>
                        <span style="color: #a1a1aa; font-size: 12px;">勾选以运行</span>
                    </div>
                    
                    <!-- 模式切换 -->
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px;">
                        <button onclick="updateNodeConfig('${node.id}', 'upscaleMode', 'local')" style="
                            padding: 6px;
                            background: ${mode === 'local' ? '#14b8a6' : '#3f3f46'};
                            color: white;
                            border: none;
                            border-radius: 4px;
                            font-size: 11px;
                            cursor: pointer;
                        ">🖥️ 本地 4x</button>
                        <button onclick="updateNodeConfig('${node.id}', 'upscaleMode', 'cloud')" style="
                            padding: 6px;
                            background: ${mode === 'cloud' ? '#14b8a6' : '#3f3f46'};
                            color: white;
                            border: none;
                            border-radius: 4px;
                            font-size: 11px;
                            cursor: pointer;
                        ">☁️ 云端</button>
                    </div>
                    
                    ${mode === 'cloud' ? `
                        <!-- 倍数选择 -->
                        <div>
                            <label style="color: #71717a; font-size: 11px;">放大倍数</label>
                            <input type="number" value="${node.config.scale || 4}" min="2" max="8"
                                class="w-full px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-sm text-white"
                                oninput="updateNodeConfig('${node.id}', 'scale', parseInt(this.value))"/>
                        </div>
                    ` : `
                        <div style="font-size: 10px; color: #71717a; text-align: center;">
                            使用 4x-UltraSharp 模型
                        </div>
                    `}
                    
                    <!-- 输入图片 -->
                    <div style="
                        width: 100%;
                        height: 120px;
                        border: 2px dashed ${sourceImage ? '#14b8a6' : '#52525b'};
                        border-radius: 8px;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        background: ${sourceImage ? '#18181b' : '#09090b'};
                        overflow: hidden;
                    ">
                        ${sourceImage ? `
                            <img src="${sourceImage}" style="max-width: 100%; max-height: 100%; object-fit: contain;"/>
                        ` : `
                            <div style="text-align: center; color: #71717a; font-size: 11px;">拖入图片</div>
                        `}
                    </div>
                    
                    <!-- 输出图片 -->
                    <div style="border-top: 1px solid #3f3f46; padding-top: 8px;">
                        ${renderNodeImage(node, '150px')}
                    </div>
                </div>
            `;
        }
    }

};



// 🆕 更新节点数据（同步到 tempWorkflowData）
function updateNodeData(nodeId, key, value) {
    if (!tempWorkflowData.nodes[nodeId]) return;
    if (!tempWorkflowData.nodes[nodeId].data) {
        tempWorkflowData.nodes[nodeId].data = {};
    }
    tempWorkflowData.nodes[nodeId].data[key] = value;
    hasUnsavedChanges = true; // ✅ 标记有未保存修改
}

// 🆕 更新节点配置
function updateNodeConfig(nodeId, key, value) {
    if (!tempWorkflowData.nodes[nodeId]) return;
    const node = tempWorkflowData.nodes[nodeId];
    
    if (!node.config) node.config = {};
    node.config[key] = value;
    
    // ✅ 特殊逻辑处理
    if (key === 'model') {
        // Banana Pro 切换：固定 2K
        if (value === 'nano-banana-pro') {
            node.config.imageSize = '2K';
        }
        // 其他模型：删除分辨率配置
        else {
            delete node.config.imageSize;
        }
        
        // MJ 模型切换
        if (['midjourney', 'niji'].includes(value)) {
            node.config.mjAction = 'imagine';
            node.config.taskId = '';
        }
    }
    
    hasUnsavedChanges = true;
    refreshNodeUI(nodeId);
}

// 🆕 同步到临时数据
function syncToTempData() {
    if (!tempWorkflowData) {
        tempWorkflowData = JSON.parse(JSON.stringify(currentProject)); // 深拷贝
    }
    
    // 更新临时数据中的节点信息
    tempWorkflowData.workflow = {
        nodes: JSON.parse(JSON.stringify(workflowNodes)),
        connections: JSON.parse(JSON.stringify(workflowConnections))
    };
    
    console.log('🔄 临时数据已更新', tempWorkflowData);
}

// 🆕 保存工作流到服务器
async function saveWorkflow() {
    if (!currentProject) {
        alert('请先选择工程');
        return;
    }
    
    try {
        UI.showLoading();
        
        const workflowData = {
            workflow: JSON.parse(JSON.stringify(tempWorkflowData))
        };
        
        console.log('💾 保存工作流...');
        console.log('   节点数:', Object.keys(tempWorkflowData.nodes).length);
        console.log('   连接数:', tempWorkflowData.connections.length);
        
        const response = await fetch(`${API_BASE_URL}/workflow/${currentProject.id}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(workflowData)
        });
        
        const result = await response.json();
        
        if (!result.success) {
            throw new Error(result.error || '保存失败');
        }
        
        savedWorkflowData = JSON.parse(JSON.stringify(tempWorkflowData));
        hasUnsavedChanges = false; // ✅ 清除未保存标记
        
        console.log('✅ 工作流已保存到文件:', result.path);
        alert('✅ 工作流已保存');
        
    } catch (error) {
        console.error('❌ 保存失败:', error);
        alert('保存失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
}
// ==================== 新增：手动加载保存的工作流 ====================
async function loadSavedWorkflow() {
    if (!currentProject) {
        alert('请先选择工程');
        return;
    }
    
    try {
        UI.showLoading();
        
        console.log('📂 检查工作流文件...');
        
        const checkResponse = await fetch(`${API_BASE_URL}/workflow/${currentProject.id}/exists`);
        const checkResult = await checkResponse.json();
        
        if (!checkResult.success || !checkResult.exists) {
            alert('该工程没有保存的工作流文件！\n\n请先点击"生成工作流"或手动创建节点。');
            return;
        }
        
        const loadResponse = await fetch(`${API_BASE_URL}/workflow/${currentProject.id}`);
        const loadResult = await loadResponse.json();
        
        if (!loadResult.success) {
            throw new Error(loadResult.error || '加载失败');
        }
        
        nuclearClearWorkflow();
        await new Promise(resolve => setTimeout(resolve, 100));
        
        // ✅ 深拷贝到 tempWorkflowData
        const workflowData = loadResult.data.workflow || loadResult.data;
        tempWorkflowData = JSON.parse(JSON.stringify(workflowData));
        
        // ✅ 保存快照
        savedWorkflowData = JSON.parse(JSON.stringify(workflowData));
        
        // 更新计数器
        const maxId = Math.max(
            ...Object.keys(tempWorkflowData.nodes).map(id => parseInt(id.split('-')[2]) || 0),
            0
        );
        workflowNodeCounter = maxId;
        
        // 渲染
        Object.values(tempWorkflowData.nodes).forEach(node => renderWorkflowNode(node));
        setTimeout(() => {
            renderWorkflowConnections();
            scrollToFirstNode();
        }, 200);
        
        console.log(`✅ 工作流已加载：${Object.keys(tempWorkflowData.nodes).length} 个节点`);
        alert(`✅ 工作流已加载！\n\n节点数：${Object.keys(tempWorkflowData.nodes).length}\n连接数：${tempWorkflowData.connections.length}`);
        
    } catch (error) {
        console.error('❌ 加载工作流失败:', error);
        alert('加载工作流失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
}
// 添加节点
// 添加节点
function addWorkflowNode(type) {
    const id = `wf-node-${++workflowNodeCounter}`;
    
    let defaultConfig = {};
    let defaultData = { value: '' };
    
    if (type === 'size') {
        defaultData.value = '16:9';  // ✅ 默认横屏
    } else if (type === 'mj-imagine') {
        defaultConfig = {
            model: 'midjourney',
            mjAction: 'imagine'
        };
    } else if (type === 'mj-action') {
        defaultConfig = {
            model: 'midjourney',
            mjAction: 'upsample',
            taskId: '',
            buttonIndex: 1
        };
    } else if (type === 'image') {
        defaultConfig = {
            model: 'sora-image'
            // ❌ 不设置 imageSize（切换到 Pro 时自动添加）
        };
    }
    
    const node = {
        id, type,
        x: 100 + workflowNodeCounter * 20,
        y: 100 + workflowNodeCounter * 20,
        data: defaultData,
        config: defaultConfig
    };
    
    tempWorkflowData.nodes[id] = node;
    renderWorkflowNode(node);
    hasUnsavedChanges = true;
}


function renderWorkflowNode(node) {
    // ✅ 删除已存在的节点
    const existingNode = document.getElementById(node.id);
    if (existingNode) {
        existingNode.remove();
    }
    
    const typeInfo = WORKFLOW_NODE_TYPES[node.type];
    const container = document.getElementById('workflow-nodes');
    
    const el = document.createElement('div');
    el.id = node.id;
    el.className = 'workflow-node';
    el.style.cssText = `
        position: absolute;
        left: ${node.x}px;
        top: ${node.y}px;
        min-width: 200px;
        background: #27272a;
        border: 2px solid #3f3f46;
        border-radius: 8px;
        z-index: 10;
        user-select: none;
    `;
    
    el.innerHTML = `
        <div class="node-header" style="
            background: ${typeInfo.color};
            padding: 8px 12px;
            border-radius: 6px 6px 0 0;
            font-weight: bold;
            font-size: 14px;
            display: flex;
            justify-content: space-between;
            align-items: center;
            cursor: move;
        ">
            <span>${typeInfo.name}</span>
            <button 
                onclick="deleteWorkflowNode('${node.id}')" 
                style="background:none;border:none;color:white;cursor:pointer;font-size:16px"
            >✕</button>
        </div>
        <!-- ✅ 关键修复：添加 node-body 类名 -->
        <div class="node-body" style="padding: 12px;">
            ${typeInfo.render(node)}
        </div>
    `;
    
    // 添加输入端口
    typeInfo.inputs.forEach((input, i) => {
        const port = document.createElement('div');
        port.className = 'workflow-port input';
        port.dataset.nodeId = node.id;
        port.dataset.port = input;
        port.style.cssText = `
            position: absolute;
            left: -6px;
            top: ${40 + i * 30}px;
            width: 12px;
            height: 12px;
            background: ${typeInfo.color};
            border: 2px solid #1a1a1a;
            border-radius: 50%;
            cursor: crosshair;
            z-index: 100;
        `;
        
        port.onmousedown = (e) => {
            e.stopPropagation();
            e.preventDefault();
            
            const existingConn = tempWorkflowData.connections.find(
                c => c.to.node === node.id && c.to.port === input
            );
            
            if (existingConn) {
                tempWorkflowData.connections = tempWorkflowData.connections.filter(c => c !== existingConn);
                renderWorkflowConnections();
                isConnectingWorkflow = true;
                workflowConnectStart = {
                    node: existingConn.from.node,
                    port: existingConn.from.port,
                    type: 'output'
                };
            } else {
                isConnectingWorkflow = true;
                workflowConnectStart = { node: node.id, port: input, type: 'input' };
            }
        };
        
        el.appendChild(port);
    });

    // 添加输出端口
    typeInfo.outputs.forEach((output, i) => {
        const port = document.createElement('div');
        port.className = 'workflow-port output';
        port.dataset.nodeId = node.id;
        port.dataset.port = output;
        port.style.cssText = `
            position: absolute;
            right: -6px;
            top: ${40 + i * 30}px;
            width: 12px;
            height: 12px;
            background: ${typeInfo.color};
            border: 2px solid #1a1a1a;
            border-radius: 50%;
            cursor: crosshair;
            z-index: 100;
        `;
        
        port.onmousedown = (e) => {
            e.stopPropagation();
            e.preventDefault();
            isConnectingWorkflow = true;
            workflowConnectStart = { node: node.id, port: output, type: 'output' };
        };
        
        el.appendChild(port);
    });

    // ✅ 只让标题栏可拖动
    const header = el.querySelector('.node-header');
    header.onmousedown = (e) => {
        if (e.target.tagName === 'BUTTON') return;
        
        e.preventDefault();
        e.stopPropagation();
        
        // 强制同步最新数据
        const currentNode = tempWorkflowData.nodes[node.id];
        if (!currentNode) return;

        selectedWorkflowNode = node.id;
        isDraggingWorkflowNode = true;
        
        const coords = getCanvasCoordinates(e);
        
        // 确保 node.x/y 是数字，防止 NaN
        const startX = parseFloat(currentNode.x) || 0;
        const startY = parseFloat(currentNode.y) || 0;
        
        workflowDragOffset = {
            x: coords.x - startX,
            y: coords.y - startY
        };
        
        // 置顶正在拖拽的节点
        document.querySelectorAll('.workflow-node').forEach(n => n.style.zIndex = '10');
        el.style.zIndex = '1000';
        el.style.borderColor = '#6366f1';
    };
                    
    container.appendChild(el);
}

// 删除节点
function deleteWorkflowNode(id) {
    document.getElementById(id)?.remove();
    delete tempWorkflowData.nodes[id];
    tempWorkflowData.connections = tempWorkflowData.connections.filter(
        c => c.from.node !== id && c.to.node !== id
    );
    renderWorkflowConnections();
    hasUnsavedChanges = true; // ✅ 确保有这行
}



// 渲染连接线
function renderWorkflowConnections() {
    const svg = document.getElementById('workflow-connections');
    if (!svg) return;
    svg.innerHTML = '';
    
    tempWorkflowData.connections.forEach((conn) => {  // ✅
        const fromNode = tempWorkflowData.nodes[conn.from.node];  // ✅
        const toNode = tempWorkflowData.nodes[conn.to.node];  // ✅
        if (!fromNode || !toNode) return;

        const typeInfoFrom = WORKFLOW_NODE_TYPES[fromNode.type];
        const typeInfoTo = WORKFLOW_NODE_TYPES[toNode.type];
        
        const fromPortIdx = typeInfoFrom.outputs.indexOf(conn.from.port);
        const toPortIdx = typeInfoTo.inputs.indexOf(conn.to.port);

        const x1 = fromNode.x + 200;
        const y1 = fromNode.y + 40 + (fromPortIdx * 30) + 6;
        
        const x2 = toNode.x;
        const y2 = toNode.y + 40 + (toPortIdx * 30) + 6;

        const dx = Math.abs(x2 - x1) / 2;
        const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        line.setAttribute('d', path);
        line.setAttribute('fill', 'none');
        line.setAttribute('pointer-events', 'none');
        line.setAttribute('stroke', conn.to.port === 'reference' ? '#ec4899' : '#6366f1');
        line.setAttribute('stroke-width', conn.to.port === 'reference' ? '3' : '2');
        
        svg.appendChild(line);
    });
}



// 内部创建节点（不触发同步）
function createAutoNodeInternal(type, options = {}) {
    const id = `wf-node-${++workflowNodeCounter}`;
    
    const node = {
        id,
        type,
        x: options.x || 100,
        y: options.y || 100,
        data: options.data || { value: type === 'size' ? '1280x720' : '' },
        config: options.config || { 
            model: 'sora-image',
            imageSize: '2K',
            mjAction: 'imagine',  // ✅ 新增
            taskId: ''            // ✅ 新增
        },
        meta: options.meta || { auto: false }
    };
    
    tempWorkflowData.nodes[id] = node;
    renderWorkflowNode(node);
    
    return id;
}
async function loadWorkflowFromProject() {
    // 这个函数现在什么都不做，或者调用手动加载
    console.log('⚠️ 请使用"加载工作流"按钮手动加载');
}

// ==================== 辅助函数：滚动到第一个节点 ====================
function scrollToFirstNode() {
    const firstNode = Object.values(tempWorkflowData.nodes)[0];
    if (firstNode) {
        const container = document.querySelector('#tab-canvas .flex-1');
        if (container) {
            container.scrollLeft = Math.max(0, firstNode.x - 300);
            container.scrollTop = Math.max(0, firstNode.y - 200);
        }
    }
}
// ==================== 新增：清除所有勾选 ====================
function clearAllSelections() {
    let count = 0;
    
    Object.values(tempWorkflowData.nodes).forEach(node => {  // ✅
        if (node.selected) {
            node.selected = false;
            count++;
            
            const el = document.getElementById(node.id);
            if (el) {
                el.style.boxShadow = 'none';
                
                if (node.type === 'image') {
                    const checkbox = el.querySelector('input[type="checkbox"]');
                    if (checkbox) {
                        checkbox.checked = false;
                    }
                }
            }
        }
    });
    
    console.log(`☐ 已清除 ${count} 个节点的勾选状态`);
    
    if (count > 0) {
        alert(`✅ 已清除 ${count} 个节点的勾选状态`);
    } else {
        alert('没有已勾选的节点');
    }
}
// ✅ 新增：从后端生成工作流
// ==================== 修复：从后端生成工作流 ====================
async function generateWorkflowFromBackend() {
    if (!currentProject) {
        alert('请先选择工程');
        return;
    }
    
    if (!currentProject.segments || currentProject.segments.length === 0) {
        alert('该工程没有分镜数据！\n\n请先在"剧本生成"页面生成剧本。');
        return;
    }
    
    try {
        UI.showLoading();
        
        console.log('🤖 调用后端生成工作流...');
        
        const response = await fetch(`${API_BASE_URL}/generate/workflow`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ project_id: currentProject.id })
        });
        
        const result = await response.json();
        
        if (!result.success) {
            throw new Error(result.error || '生成失败');
        }
        
        console.log('✅ 后端返回工作流');
        
        nuclearClearWorkflow();
        await new Promise(resolve => setTimeout(resolve, 100));
        
        // ✅ 加载生成的工作流到 tempWorkflowData
        tempWorkflowData = JSON.parse(JSON.stringify(result.workflow));
        
        // 更新计数器
        const maxId = Math.max(
            ...Object.keys(tempWorkflowData.nodes).map(id => parseInt(id.split('-')[2]) || 0),
            0
        );
        workflowNodeCounter = maxId;
        
        // 渲染
        Object.values(tempWorkflowData.nodes).forEach(node => renderWorkflowNode(node));
        setTimeout(() => {
            renderWorkflowConnections();
            scrollToFirstNode();
        }, 200);
        
        console.log(`✅ 工作流已生成：${Object.keys(tempWorkflowData.nodes).length} 个节点`);
        alert(`✅ 工作流已生成！\n\n节点数：${Object.keys(tempWorkflowData.nodes).length}\n连接数：${tempWorkflowData.connections.length}\n\n别忘了点击"保存工作流"保存你的修改！`);
        
    } catch (error) {
        console.error('❌ 生成工作流失败:', error);
        alert('生成工作流失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
}

// 执行工作流
async function runWorkflow(mode = 'missing') {
    let standardNodes = Object.values(tempWorkflowData.nodes).filter(n => n.type === 'image');
    let mjNodes = Object.values(tempWorkflowData.nodes).filter(n => n.type === 'mj-imagine' || n.type === 'mj-action');
    let comfyNodes = Object.values(tempWorkflowData.nodes).filter(n => n.type === 'comfyui-upscale');
    let cfImageNodes = Object.values(tempWorkflowData.nodes).filter(n => n.type === 'cf-image');
    let cfVideoNodes = Object.values(tempWorkflowData.nodes).filter(n => n.type === 'cf-video');
    
    if (mode === 'missing') {
        standardNodes = standardNodes.filter(n => !n.data.image);
        mjNodes = mjNodes.filter(n => !n.data.image);
        comfyNodes = comfyNodes.filter(n => !n.data.image);
        cfImageNodes = cfImageNodes.filter(n => !n.data.image);
        cfVideoNodes = cfVideoNodes.filter(n => !n.data.video);
    } else if (mode === 'selected') {
        standardNodes = standardNodes.filter(n => n.selected);
        mjNodes = mjNodes.filter(n => n.selected);
        comfyNodes = comfyNodes.filter(n => n.selected);
        cfImageNodes = cfImageNodes.filter(n => n.selected);
        cfVideoNodes = cfVideoNodes.filter(n => n.selected);
    }
    
    const totalNodes = standardNodes.length + mjNodes.length + comfyNodes.length + cfImageNodes.length + cfVideoNodes.length;
    if (totalNodes === 0) {
        alert(mode === 'selected' ? '请先勾选要运行的节点' : '没有需要执行的节点');
        return;
    }
    
    console.log(`\n🚀 开始工作流 (${mode})`);
    console.log(`   标准: ${standardNodes.length}, MJ: ${mjNodes.length}, ComfyUI: ${comfyNodes.length}`);
    console.log(`   CF图: ${cfImageNodes.length}, CF视频: ${cfVideoNodes.length}`);
    
    // ✅ 标记所有节点为运行中
    [...standardNodes, ...mjNodes, ...comfyNodes, ...cfImageNodes, ...cfVideoNodes].forEach(node => 
        updateNodeStatus(node.id, 'running')
    );
    
    let successCount = 0, failCount = 0;
    
    // ==================== 1️⃣ 并行执行：标准模型 + MJ + 本地 ComfyUI ====================
    console.log('\n📦 并行执行：标准模型 + MJ');
    const parallelTasks = [
        ...standardNodes.map(node => generateStandardImage(node)),
        ...mjNodes.map(node => generateMJImage(node))
    ];

    if (parallelTasks.length > 0) {
        const parallelResults = await Promise.allSettled(parallelTasks);
        parallelResults.forEach((result, index) => {
            const node = index < standardNodes.length 
                ? standardNodes[index] 
                : mjNodes[index - standardNodes.length];
            
            if (result.status === 'fulfilled') {
                successCount++;
                updateNodeStatus(node.id, 'success');
            } else {
                failCount++;
                updateNodeStatus(node.id, 'error');
                console.error(`❌ ${node.id} 失败:`, result.reason);
            }
        });
    }

    // ==================== 2️⃣ 串行执行：本地 ComfyUI + CF 节点 ====================
    const allSerialNodes = [...comfyNodes, ...cfImageNodes, ...cfVideoNodes];

    if (allSerialNodes.length > 0) {
        console.log(`\n⏳ 串行执行：${allSerialNodes.length} 个任务（ComfyUI + CF）`);
        
        for (let i = 0; i < allSerialNodes.length; i++) {
            const node = allSerialNodes[i];
            console.log(`\n[${i + 1}/${allSerialNodes.length}] 执行节点: ${node.id} (${node.type})`);
            
            try {
                if (node.type === 'comfyui-upscale') {
                    await runComfyUIUpscale(node);
                } else if (node.type === 'cf-image') {
                    await runCFImage(node);
                } else if (node.type === 'cf-video') {
                    await runCFVideo(node);
                }
                
                successCount++;
                updateNodeStatus(node.id, 'success');
                console.log(`✅ [${i + 1}/${allSerialNodes.length}] 完成`);
                
            } catch (error) {
                failCount++;
                updateNodeStatus(node.id, 'error');
                console.error(`❌ [${i + 1}/${allSerialNodes.length}] 失败:`, error);
            }
            
            // ✅ 每个任务之间加 1 秒延迟
            if (i < allSerialNodes.length - 1) {
                console.log('   ⏱️ 等待 1 秒...');
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
        }
    }
}


async function runCFImage(node) {
    const mode = node.config.mode || 't2i';
    console.log(`☁️ [CF 图片] 节点: ${node.id} (${mode})`);
    
    // ✅ 尝试从文本节点获取提示词
    let prompt = node.data.prompt || '';
    const textConn = tempWorkflowData.connections.find(
        c => c.to.node === node.id && c.to.port === 'text'
    );
    if (textConn) {
        const textNode = tempWorkflowData.nodes[textConn.from.node];
        if (textNode) {
            prompt = textNode.data.value || '';
            console.log(`   📝 从文本节点获取提示词: ${prompt.substring(0, 30)}...`);
        }
    }
    
    if (!prompt.trim()) {
        throw new Error('提示词为空');
    }
    
    if (mode === 'i2i' && !node.data.sourceImage) {
        throw new Error('图生图模式需要输入图片');
    }
    
    // ✅ 尝试从尺寸节点获取尺寸
    let width = node.config.width || 720;
    let height = node.config.height || 1280;
    
    const sizeConn = tempWorkflowData.connections.find(
        c => c.to.node === node.id && c.to.port === 'size'
    );
    if (sizeConn) {
        const sizeNode = tempWorkflowData.nodes[sizeConn.from.node];
        if (sizeNode) {
            const sizeValue = sizeNode.data.value || '720x1280';
            
            // 解析尺寸（支持比例和像素）
            if (sizeValue.includes('x')) {
                // 像素格式：1024x1024
                const [w, h] = sizeValue.split('x').map(v => parseInt(v));
                width = w;
                height = h;
            } else if (sizeValue.includes(':')) {
                // 比例格式：16:9（保持当前逻辑或转换为像素）
                // 这里简化处理，使用默认值
                console.log(`   ⚠️ 比例格式暂不支持，使用默认尺寸`);
            }
            
            console.log(`   📐 从尺寸节点获取: ${width}x${height}`);
        }
    }
    
    const requestBody = {
        prompt: prompt,
        width: width,
        height: height
    };
    
    if (mode === 'i2i') {
        requestBody.image_path = node.data.sourceImage.replace(`${STATIC_BASE_URL}/`, '').split('?')[0];
    }
    
    console.log(`📤 发送 CF 图片请求 (${mode})`);
    
    const response = await fetch(`${API_BASE_URL}/cloud/${mode === 't2i' ? 'text-to-image' : 'edit-image'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody)
    });
    
    const result = await response.json();
    
    if (!result.success) {
        throw new Error(result.error || 'CF 图片生成失败');
    }
    
    // 保存历史
    if (!node.data.imageHistory) node.data.imageHistory = [];
    if (node.data.image) {
        node.data.imageHistory.push({
            image: node.data.image,
            imageInfo: node.data.imageInfo,
            timestamp: Date.now(),
            source: 'generate'
        });
    }
    
    node.data.image = result.image_url;
    node.data.imageInfo = await extractImageInfo(result.image_url);
    
    addToHistory(node.id, node.data.image, node.data.imageInfo);
    
    setTimeout(() => {
        refreshNodeUI(node.id);
    }, 100);
    
    console.log(`✅ [CF 图片] 完成`);
    
    return result;
}

async function runCFVideo(node) {
    console.log(`☁️ [CF 视频] 节点: ${node.id}`);
    
    if (!node.data.sourceImage) {
        throw new Error('请先拖入图片');
    }
    
    // ✅ 尝试从文本节点获取提示词
    let prompt = node.data.prompt || '';
    const textConn = tempWorkflowData.connections.find(
        c => c.to.node === node.id && c.to.port === 'text'
    );
    if (textConn) {
        const textNode = tempWorkflowData.nodes[textConn.from.node];
        if (textNode) {
            prompt = textNode.data.value || '';
            console.log(`   📝 从文本节点获取提示词: ${prompt.substring(0, 30)}...`);
        }
    }
    
    if (!prompt.trim()) {
        throw new Error('提示词为空');
    }
    
    const requestBody = {
        image_path: node.data.sourceImage.replace(`${STATIC_BASE_URL}/`, '').split('?')[0],
        prompt: prompt,
        frames: node.config.frames || 3,
        resolution: node.config.resolution || 1024,
        fps: node.config.fps || 30
    };
    
    console.log(`📤 发送 CF 视频请求`);
    
    const response = await fetch(`${API_BASE_URL}/cloud/image-to-video`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody)
    });
    
    const result = await response.json();
    
    if (!result.success) {
        throw new Error(result.error || 'CF 视频生成失败');
    }
    
    node.data.video = result.video_url;
    
    setTimeout(() => {
        refreshNodeUI(node.id);
    }, 100);
    
    console.log(`✅ [CF 视频] 完成: ${result.video_url}`);
    
    return result;
}


function startImageDrag(event, nodeId, gridIndex = null) {
    event.stopPropagation();
    event.preventDefault();  // ✅ 添加这行，阻止默认行为
    
    const node = tempWorkflowData.nodes[nodeId];
    if (!node) return;
    
    let sourceImageInfo = null;
    let sourceMJTaskId = null;
    
    // 宫格切分节点的子图
    if (gridIndex !== null && node.type === 'grid-split') {
        const splitResults = node.data.splitResults || [];
        const targetImage = splitResults.find(img => img.index === gridIndex);
        if (!targetImage) return;
        
        draggingImage = targetImage.url;
        dragSourceNodeId = nodeId;
        
        console.log(`📌 拖拽宫格图片: ${nodeId} - 索引 ${gridIndex}`);
    }
    // 普通节点
    else {
        if (!node.data.image) return;
        draggingImage = node.data.image;
        dragSourceNodeId = nodeId;
        
        sourceImageInfo = node.data.imageInfo ? { ...node.data.imageInfo } : null;
        sourceMJTaskId = node.config?.taskId || node.data?.mjTaskId || null;
        
        console.log(`📌 拖拽图片: ${nodeId}`);
        if (sourceMJTaskId) console.log(`   MJ TaskID: ${sourceMJTaskId}`);
    }
    
    // 创建拖拽指示器
    dragIndicator = document.createElement('div');
    dragIndicator.style.cssText = `
        position: fixed;
        width: 80px;
        height: 80px;
        background-image: url(${draggingImage});
        background-size: cover;
        background-position: center;
        border: 2px solid #10b981;
        border-radius: 8px;
        pointer-events: none;
        z-index: 99999;
        opacity: 0.8;
        box-shadow: 0 4px 12px rgba(0,0,0,0.5);
    `;
    document.body.appendChild(dragIndicator);
    
    const moveHandler = (e) => {
        if (!dragIndicator) return;
        dragIndicator.style.left = (e.clientX + 10) + 'px';
        dragIndicator.style.top = (e.clientY + 10) + 'px';
    };
    
    // ✅ 恢复原来的 mouseup 逻辑
    const mouseupHandler = (e) => {
        const targetNode = e.target.closest('.workflow-node');
        
        if (targetNode && draggingImage) {
            const targetNodeId = targetNode.id;
            const targetNodeData = tempWorkflowData.nodes[targetNodeId];
            
            if (!targetNodeData) {
                console.log('❌ 目标节点不存在');
                cleanup();
                return;
            }
            
            console.log(`🎯 尝试放置到: ${targetNodeId} (${targetNodeData.type})`);
            
            // 宫格切分节点
            if (targetNodeData.type === 'grid-split') {
                targetNodeData.data.sourceImage = draggingImage;
                targetNodeData.data.splitResults = [];
                targetNodeData.config.gridType = null;
                refreshNodeUI(targetNodeId);
                hasUnsavedChanges = true;
                console.log(`✅ 图片已放入宫格节点: ${targetNodeId}`);
                cleanup();
                return;
            }
            
            // ComfyUI 放大节点
            if (targetNodeData.type === 'comfyui-upscale') {
                targetNodeData.data.sourceImage = draggingImage;
                refreshNodeUI(targetNodeId);
                hasUnsavedChanges = true;
                console.log(`✅ 图片已放入 ComfyUI 放大节点: ${targetNodeId}`);
                cleanup();
                return;
            }
            
            // ✅ 新增：CF 图片节点（图生图模式）
            if (targetNodeData.type === 'cf-image') {
                targetNodeData.data.sourceImage = draggingImage;
                // 自动切换到图生图模式
                if (targetNodeData.config.mode !== 'i2i') {
                    targetNodeData.config.mode = 'i2i';
                }
                refreshNodeUI(targetNodeId);
                hasUnsavedChanges = true;
                console.log(`✅ 图片已放入 CF 图片节点: ${targetNodeId}`);
                cleanup();
                return;
            }
            
            // ✅ 新增：CF 视频节点
            if (targetNodeData.type === 'cf-video') {
                targetNodeData.data.sourceImage = draggingImage;
                refreshNodeUI(targetNodeId);
                hasUnsavedChanges = true;
                console.log(`✅ 图片已放入 CF 视频节点: ${targetNodeId}`);
                cleanup();
                return;
            }
            
            // 其他节点类型判断（image, imageInput, mj-imagine, mj-action）
            const canReceiveImage = ['image', 'imageInput', 'mj-imagine', 'mj-action'].includes(targetNodeData.type);
            
            if (!canReceiveImage) {
                console.warn(`⚠️ 节点类型 ${targetNodeData.type} 不支持接收图片`);
                cleanup();
                return;
            }
            
            console.log(`✅ 节点类型 ${targetNodeData.type} 支持接收图片`);
            
            // MJ 操作节点自动填充任务ID
            if (targetNodeData.type === 'mj-action' && sourceMJTaskId) {
                targetNodeData.config.taskId = sourceMJTaskId;
                targetNodeData.data.mjTaskId = sourceMJTaskId;
                console.log(`✅ 自动填充任务ID: ${sourceMJTaskId}`);
            }
            
            // 保存历史
            if (!targetNodeData.data.imageHistory) {
                targetNodeData.data.imageHistory = [];
            }
            
            if (targetNodeData.data.image) {
                const alreadyExists = targetNodeData.data.imageHistory.some(
                    h => h.image === targetNodeData.data.image
                );
                
                if (!alreadyExists) {
                    targetNodeData.data.imageHistory.push({
                        image: targetNodeData.data.image,
                        imageInfo: targetNodeData.data.imageInfo,
                        taskId: targetNodeData.config?.taskId,
                        mjTaskId: targetNodeData.data?.mjTaskId,
                        timestamp: Date.now(),
                        source: 'drag'
                    });
                    console.log(`📚 保存旧图到历史 (共 ${targetNodeData.data.imageHistory.length} 张)`);
                }
            }
            
            // 更新当前图片
            targetNodeData.data.image = draggingImage;
            targetNodeData.data.imageInfo = sourceImageInfo;
            
            if (sourceMJTaskId) {
                targetNodeData.data.mjTaskId = sourceMJTaskId;
            }
            
            refreshNodeUI(targetNodeId);
            hasUnsavedChanges = true;
            
            console.log(`✅ 图片已复制: ${dragSourceNodeId} → ${targetNodeId}`);
            if (sourceMJTaskId) {
                console.log(`   📎 包含 MJ 任务ID: ${sourceMJTaskId}`);
            }
        }
        
        cleanup();
    };
    
    const escHandler = (e) => {
        if (e.key === 'Escape') {
            console.log('❌ 用户取消拖拽');
            cleanup();
        }
    };
    
    const cleanup = () => {
        if (dragIndicator) {
            dragIndicator.remove();
            dragIndicator = null;
        }
        draggingImage = null;
        dragSourceNodeId = null;
        
        document.removeEventListener('mousemove', moveHandler);
        document.removeEventListener('mouseup', mouseupHandler);  // ✅ 改回 mouseup
        document.removeEventListener('keydown', escHandler);
        
        console.log('🧹 拖拽状态已清理');
    };
    
    document.addEventListener('mousemove', moveHandler);
    document.addEventListener('mouseup', mouseupHandler);  // ✅ 改回 mouseup
    document.addEventListener('keydown', escHandler);
    
    console.log(`💡 拖拽并释放到目标节点`);
}

// ✅ 历史生成记录管理
let historyPanelExpanded = true;
let generatedImagesHistory = [];

// 切换历史面板
function toggleHistoryPanel() {
    historyPanelExpanded = !historyPanelExpanded;
    const panel = document.getElementById('history-panel');
    const icon = document.getElementById('history-toggle-icon');
    
    if (historyPanelExpanded) {
        panel.style.display = 'block';
        icon.textContent = '▼';
    } else {
        panel.style.display = 'none';
        icon.textContent = '▶';
    }
}

// 添加到历史记录
function addToHistory(nodeId, imagePath, imageInfo) {
    const node = tempWorkflowData.nodes[nodeId];  // ✅
    if (!node) return;
    
    const historyItem = {
        id: `history-${Date.now()}`,
        nodeId: nodeId,
        nodeName: `${WORKFLOW_NODE_TYPES[node.type]?.name || '节点'} ${nodeId}`,
        imagePath: imagePath,
        imageInfo: imageInfo,
        timestamp: Date.now()
    };
    
    generatedImagesHistory.unshift(historyItem);
    
    if (generatedImagesHistory.length > 100) {
        generatedImagesHistory.pop();
    }
    
    renderHistoryPanel();
}

// 渲染历史面板
function renderHistoryPanel() {
    const panel = document.getElementById('history-panel');
    if (!panel) return;
    
    if (generatedImagesHistory.length === 0) {
        panel.innerHTML = '<div class="text-xs text-zinc-400 text-center py-4">暂无历史记录</div>';
        return;
    }
    
    panel.innerHTML = generatedImagesHistory.map(item => {
        const timeStr = new Date(item.timestamp).toLocaleTimeString('zh-CN', { 
            hour: '2-digit', 
            minute: '2-digit' 
        });
        
        const node = tempWorkflowData.nodes[item.nodeId];  // ✅
        const typeEmoji = node ? WORKFLOW_NODE_TYPES[node.type]?.name.split(' ')[0] : '🖼️';
        
        return `
            <div 
                class="history-item"
                style="
                    background: #18181b;
                    border: 1px solid #3f3f46;
                    border-radius: 6px;
                    padding: 6px;
                    cursor: grab;
                    transition: all 0.2s;
                "
                onclick="startHistoryImageDrag(event, '${item.id}')"
                onmouseover="this.style.borderColor='#6366f1'"
                onmouseout="this.style.borderColor='#3f3f46'"
            >
                <div style="display: flex; gap: 6px; align-items: center;">
                    <img 
                        src="${item.imagePath}" 
                        style="
                            width: 40px;
                            height: 40px;
                            object-fit: cover;
                            border-radius: 4px;
                            flex-shrink: 0;
                        "
                    />
                    <div style="flex: 1; min-width: 0;">
                        <div style="font-size: 10px; color: #a1a1aa; display: flex; align-items: center; gap: 4px;">
                            <span>${typeEmoji}</span>
                            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${item.nodeName}</span>
                        </div>
                        <div style="font-size: 9px; color: #71717a;">${timeStr}</div>
                        ${item.imageInfo ? `
                            <div style="font-size: 9px; color: #52525b;">
                                ${item.imageInfo.width}x${item.imageInfo.height}
                            </div>
                        ` : ''}
                    </div>
                </div>
            </div>
        `;
    }).join('');
}

// 从历史记录开始拖拽
function startHistoryImageDrag(event, historyId) {
    const item = generatedImagesHistory.find(h => h.id === historyId);
    if (!item) return;
    
    draggingImage = item.imagePath;
    dragSourceNodeId = 'history';
    
    const sourceImageInfo = item.imageInfo || null;
    
    // 创建指示器
    dragIndicator = document.createElement('div');
    dragIndicator.style.cssText = `
        position: fixed;
        width: 80px;
        height: 80px;
        background-image: url(${item.imagePath});
        background-size: cover;
        background-position: center;
        border: 2px solid #10b981;
        border-radius: 8px;
        pointer-events: none;
        z-index: 99999;
        opacity: 0.8;
        box-shadow: 0 4px 12px rgba(0,0,0,0.5);
    `;
    document.body.appendChild(dragIndicator);
    
    const moveHandler = (e) => {
        if (!dragIndicator) return;
        dragIndicator.style.left = (e.clientX + 10) + 'px';
        dragIndicator.style.top = (e.clientY + 10) + 'px';
    };
    
    // ✅ 改为 click 事件
    let clickEnabled = false;
    setTimeout(() => {
        clickEnabled = true;
    }, 300);
    
    const clickHandler = (e) => {
        if (!clickEnabled) return;
        
        const targetNode = e.target.closest('.workflow-node');
        
        if (targetNode && draggingImage) {
            const targetNodeId = targetNode.id;
            const targetNodeData = tempWorkflowData.nodes[targetNodeId];
            
            if (targetNodeData) {
                const canReceiveImage = targetNodeData.type === 'image' || 
                                    targetNodeData.type === 'imageInput' ||
                                    targetNodeData.type === 'mj-node';
                
                if (canReceiveImage) {

                    
                    targetNodeData.data.image = draggingImage;
                    targetNodeData.data.imageInfo = sourceImageInfo;
                    
                    refreshNodeUI(targetNodeId);
                    hasUnsavedChanges = true;
                    
                    console.log(`✅ 历史图片已复制到: ${targetNodeId}`);
                }
            }
        }
        
        cleanup();
    };
    
    const escHandler = (e) => {
        if (e.key === 'Escape') {
            cleanup();
        }
    };
    
    const cleanup = () => {
        if (dragIndicator) {
            dragIndicator.remove();
            dragIndicator = null;
        }
        draggingImage = null;
        dragSourceNodeId = null;
        
        document.removeEventListener('mousemove', moveHandler);
        document.removeEventListener('click', clickHandler);
        document.removeEventListener('keydown', escHandler);
    };
    
    document.addEventListener('mousemove', moveHandler);
    document.addEventListener('click', clickHandler);
    document.addEventListener('keydown', escHandler);
    
    console.log(`📜 从历史拖拽: ${item.nodeName}（移动鼠标后点击目标节点放置）`);
}


// ✅ 刷新节点UI（已存在，确保正确）
function refreshNodeUI(nodeId) {
    const node = tempWorkflowData.nodes[nodeId];
    if (!node) return;
    
    const el = document.getElementById(nodeId);
    if (!el) {
        console.warn(`⚠️ 节点 ${nodeId} 不存在，重新创建`);
        renderWorkflowNode(node);
        return;
    }
    
    const typeInfo = WORKFLOW_NODE_TYPES[node.type];
    if (!typeInfo || !typeInfo.render) return;
    
    // ✅ 修复：精确选择 node-body 容器
    const bodyDiv = el.querySelector('.node-body');
    if (bodyDiv) {
        bodyDiv.innerHTML = typeInfo.render(node);
        console.log(`✨ 节点 ${nodeId} UI已刷新`);
    } else {
        console.error(`❌ 节点 ${nodeId} 没有 node-body 容器`);
    }
}



// ✅ 新增：更新节点状态指示器
function updateNodeStatus(nodeId, status) {
    const node = tempWorkflowData.nodes[nodeId];
    if (!node) return;
    
    const el = document.getElementById(nodeId);
    if (!el) return;
    
    const header = el.querySelector('div:first-child');
    if (!header) return;
    
    // 移除旧状态
    header.style.opacity = '1';
    
    // 添加状态指示
    let statusIcon = '';
    let statusColor = '';
    
    if (status === 'running') {
        statusIcon = '<div style="display:inline-block;width:14px;height:14px;border:2px solid #f59e0b;border-top-color:transparent;border-radius:50%;animation:spin 1s linear infinite"></div>';
        statusColor = '#f59e0b'; // 橙色
        header.style.opacity = '0.7';
        
        // 添加旋转动画（如果还没有）
        if (!document.getElementById('spin-animation')) {
            const style = document.createElement('style');
            style.id = 'spin-animation';
            style.textContent = '@keyframes spin { to { transform: rotate(360deg); } }';
            document.head.appendChild(style);
        }
    } else if (status === 'success') {
        statusIcon = '✅';
        statusColor = '#10b981'; // 绿色
    } else if (status === 'error') {
        statusIcon = '❌';
        statusColor = '#ef4444'; // 红色
    }
    
    // 更新标题
    const titleSpan = header.querySelector('span:first-child');
    if (titleSpan) {
        const originalText = titleSpan.textContent.replace(/[⏳✅❌]\s*/g, '');
        if (status === 'running') {
            titleSpan.innerHTML = `${statusIcon} ${originalText}`;
        } else {
            titleSpan.textContent = `${statusIcon} ${originalText}`;
        }
    }
    
    // 添加边框颜色
    el.style.borderColor = statusColor;
    
    // 成功后恢复
    if (status === 'success' || status === 'error') {
        setTimeout(() => {
            header.style.opacity = '1';
            if (status === 'success') {
                el.style.borderColor = '#3f3f46';
            }
        }, 2000);
    }
}
async function collectReferenceImages(nodeId, visited = new Set()) {
    if (visited.has(nodeId)) {
        console.warn(`⚠️ 检测到循环引用: ${nodeId}`);
        return [];
    }
    visited.add(nodeId);
    
    const references = [];
    
    const refConns = tempWorkflowData.connections.filter(  // ✅
        c => c.to.node === nodeId && c.to.port === 'reference'
    );
    
    console.log(`🔍 节点 ${nodeId} 有 ${refConns.length} 个参考图连接`);
    
    for (const conn of refConns) {
        const sourceNode = tempWorkflowData.nodes[conn.from.node];  // ✅
        if (!sourceNode) continue;
        
        console.log(`  - 来源节点: ${sourceNode.id} (${sourceNode.type})`);
        
        if (sourceNode.type === 'imageInput' || sourceNode.type === 'image') {
            if (sourceNode.data.image) {
                references.push({
                    nodeId: sourceNode.id,
                    nodeName: sourceNode.id,
                    image: sourceNode.data.image,
                    type: sourceNode.type
                });
                console.log(`    ✅ 已添加参考图: ${sourceNode.data.image}`);
                
                if (sourceNode.type === 'image') {
                    const upstreamRefs = await collectReferenceImages(sourceNode.id, visited);
                    references.push(...upstreamRefs);
                }
            } else {
                console.warn(`    ⚠️ 节点 ${sourceNode.id} 没有图片`);
            }
        }
    }
    
    console.log(`✅ 节点 ${nodeId} 共收集到 ${references.length} 个参考图`);
    return references;
}
// ✅ 单个节点生成函数（可复用）
async function generateNodeImage(node) {
    const isMJNode = node.type === 'mj-node';
    const isMJ = isMJNode || ['midjourney', 'niji'].includes(node.config?.model);
    
    console.log(`\n🎨 开始生成节点: ${node.id}`);
    console.log(`   节点类型: ${node.type}`);
    console.log(`   是否MJ: ${isMJ}`);
    
    try {
        if (isMJ) {
            return await generateMJImage(node);
        } else {
            return await generateStandardImage(node);
        }
    } catch (error) {
        console.error(`❌ 节点 ${node.id} 生成失败:`, error.message);
        throw error;
    }
}

/**
 * ✅ 普通图像生成（Sora、GPT、Banana等）
 */
async function generateStandardImage(node) {
    console.log(`📸 [标准模式] 节点: ${node.id}`);
    
    // 1️⃣ 获取文本输入
    const textConn = tempWorkflowData.connections.find(
        c => c.to.node === node.id && c.to.port === 'text'
    );
    
    if (!textConn) {
        throw new Error(`节点 ${node.id} 缺少文本输入`);
    }
    
    const textNode = tempWorkflowData.nodes[textConn.from.node];
    const prompt = textNode?.data?.value || '';
    
    if (!prompt.trim()) {
        throw new Error(`节点 ${node.id} 提示词为空`);
    }
    
    console.log(`   提示词: ${prompt.substring(0, 60)}...`);
    
    // 2️⃣ 获取尺寸（从尺寸节点）
    const sizeConn = tempWorkflowData.connections.find(
        c => c.to.node === node.id && c.to.port === 'size'
    );
    
    const sizeNode = sizeConn ? tempWorkflowData.nodes[sizeConn.from.node] : null;
    const userSize = sizeNode?.data?.value || '1:1';  // 用户选择的比例
    
    // 3️⃣ 判断平台
    const model = node.config.model || 'sora-image';
    let platform;
    if (['sora-image', 'gpt-image-1.5'].includes(model)) {
        platform = 'grs';
    } else if (model.includes('banana')) {
        platform = 'yunwu-gemini';
    }
    
    // 4️⃣ ✅ 映射尺寸
    const mappedSize = SIZE_MAPPING[userSize]?.[platform] || '1:1';
    
    console.log(`   用户尺寸: ${userSize}`);
    console.log(`   映射尺寸: ${mappedSize} (${platform})`);
    
    // 5️⃣ 收集参考图
    const refImages = await collectReferenceImages(node.id);
    let reference_urls = null;
    
    if (refImages.length > 0) {
        reference_urls = [];
        console.log(`   📎 参考图: ${refImages.length} 张`);
        
        for (const ref of refImages) {
            const refPath = ref.image.replace(`${STATIC_BASE_URL}/`, '').split('?')[0];
            
            try {
                const uploadResp = await fetch(`${API_BASE_URL}/upload/reference`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ image_path: refPath })
                });
                const uploadResult = await uploadResp.json();
                if (uploadResult.success) {
                    reference_urls.push(uploadResult.url);
                }
            } catch (e) {
                console.warn(`   ⚠️ 上传参考图失败:`, e.message);
            }
        }
    }
    
    // 6️⃣ 构建请求体
    const savePath = currentProject 
        ? `images/${currentProject.id}/workflow/${node.id}.png`
        : `images/workflow/${node.id}.png`;
    
    const requestBody = {
        prompt: prompt,
        model: model,
        save_path: savePath,
        reference_urls: reference_urls
    };
    
    // 7️⃣ ✅ 根据平台添加尺寸参数
    if (platform === 'grs') {
        // GRS：只传 size
        requestBody.size = mappedSize;
        console.log(`   📐 GRS size: ${mappedSize}`);
        
    } else if (platform === 'yunwu-gemini') {
        // Banana：传 aspectRatio + imageSize (Pro)
        requestBody.size = mappedSize;  // 后端兼容
        requestBody.image_size = node.config.imageSize;  // Banana Pro 才有值
        
        if (requestBody.image_size) {
            console.log(`   🍌 Banana Pro: aspectRatio=${mappedSize}, imageSize=${requestBody.image_size}`);
        } else {
            console.log(`   🍌 Banana: aspectRatio=${mappedSize}`);
        }
    }
    
    // 8️⃣ 调用后端
    console.log(`📤 发送请求...`);
    
    const response = await fetch(`${API_BASE_URL}/generate/image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody)
    });
    
    const result = await response.json();
    
    if (!result.success) {
        throw new Error(result.error || '生成失败');
    }
    
    // 9️⃣ 更新节点数据
    if (!node.data.imageHistory) {
        node.data.imageHistory = [];
    }

    if (node.data.image) {
        const alreadyExists = node.data.imageHistory.some(
            h => h.image === node.data.image
        );
        
        if (!alreadyExists) {
            node.data.imageHistory.push({
                image: node.data.image,
                imageInfo: node.data.imageInfo,
                taskId: node.config?.taskId,
                mjTaskId: node.data?.mjTaskId,
                timestamp: Date.now(),
                source: 'generate'
            });
            console.log(`📚 生成前保存旧图 (共 ${node.data.imageHistory.length} 张)`);
        }
    }

    node.data.image = `${STATIC_BASE_URL}/${result.image_path}?t=${Date.now()}`;
    node.data.imageInfo = await extractImageInfo(node.data.image);
    
    addToHistory(node.id, node.data.image, node.data.imageInfo);
    
    setTimeout(() => {
        refreshNodeUI(node.id);
    }, 100);
    
    console.log(`✅ [标准模式] 完成: ${result.image_path}`);
    
    return result;
}
        


async function generateMJImage(node) {
    console.log(`🎨 [MJ模式] 节点: ${node.id} (${node.type})`);
    
    const isMJImagine = node.type === 'mj-imagine';
    const isMJAction = node.type === 'mj-action';
    const mjAction = node.config.mjAction || 'imagine';
    const model = node.config.model || 'midjourney';
    console.log(`   读取到的模型: ${model}`);  // ✅ 添加这行
    let prompt = '';
    let reference_urls = null;
    
    // ==================== MJ 生成节点 ====================
    if (isMJImagine) {
        // Imagine 操作：需要提示词
        if (mjAction === 'imagine') {
            const textConn = tempWorkflowData.connections.find(
                c => c.to.node === node.id && c.to.port === 'text'
            );
            
            if (!textConn) throw new Error('缺少文本输入');
            
            const textNode = tempWorkflowData.nodes[textConn.from.node];
            prompt = textNode?.data?.value || '';
            
            if (!prompt.trim()) throw new Error('提示词为空');
            
            console.log(`   📝 Imagine 提示词: ${prompt.substring(0, 60)}...`);
        }
        
        // Blend/Describe/Imagine 都可能需要参考图
        if (['blend', 'describe', 'imagine'].includes(mjAction)) {
            const refImages = await collectReferenceImages(node.id);
            
            // Blend 至少需要 2 张
            if (mjAction === 'blend' && refImages.length < 2) {
                throw new Error('Blend 需要至少 2 张参考图');
            }
            // Describe 需要 1 张
            if (mjAction === 'describe' && refImages.length === 0) {
                throw new Error('Describe 需要 1 张参考图');
            }
            
            // 上传参考图
            if (refImages.length > 0) {
                reference_urls = [];
                console.log(`   📎 上传 ${refImages.length} 张参考图...`);
                for (const ref of refImages) {
                    const refPath = ref.image.replace(`${STATIC_BASE_URL}/`, '').split('?')[0];
                    try {
                        const uploadResp = await fetch(`${API_BASE_URL}/upload/reference`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ image_path: refPath })
                        });
                        const uploadResult = await uploadResp.json();
                        if (uploadResult.success) {
                            reference_urls.push(uploadResult.url);
                            console.log(`      ✅ ${uploadResult.url}`);
                        }
                    } catch (e) {
                        console.warn('      ⚠️ 上传失败:', e);
                    }
                }
            }
        }
    }
    
    // ==================== MJ 操作节点 ====================
    if (isMJAction) {
        // 所有操作都需要 task_id
        if (!node.config.taskId) {
            throw new Error('缺少任务ID，请从 MJ 生成节点拖拽图片');
        }
        console.log(`   🎯 操作目标: ${node.config.taskId}`);
    }
    
    // ==================== 构建请求 ====================
    const savePath = currentProject 
        ? `images/${currentProject.id}/workflow/${node.id}.png`
        : `images/workflow/${node.id}.png`;
    
    const requestBody = {
        prompt: prompt || '',
        model: model,
        size: '1:1',
        save_path: savePath,
        reference_urls: reference_urls,
        botType: model === 'niji' ? 'NIJI_JOURNEY' : 'MID_JOURNEY'  // ✅ 始终添加
    };
    console.log('📤 [调试] 完整请求体:', JSON.stringify(requestBody, null, 2)); 
    // ✅ 添加操作类型（mj-imagine 的非 imagine 操作，或 mj-action 的所有操作）
    if (isMJImagine && mjAction !== 'imagine') {
        requestBody.action = mjAction;
    } else if (isMJAction) {
        requestBody.action = mjAction;
    }
    
    // ✅ 添加操作参数（upsample/variation/reroll）
    if (['upsample', 'variation', 'reroll'].includes(mjAction)) {
        requestBody.task_id = node.config.taskId;
        
        if (mjAction === 'reroll') {
            console.log(`   🔄 重新生成`);
        } else {
            requestBody.button_index = node.config.buttonIndex || 1;
            console.log(`   🎲 ${mjAction === 'upsample' ? '放大' : '变体'} 按钮: ${requestBody.button_index}`);
        }
    }
    
    console.log('📤 发送 MJ 请求:', {
        model: requestBody.model,
        botType: requestBody.botType,
        action: requestBody.action || 'imagine',
        has_prompt: !!requestBody.prompt,
        has_refs: !!requestBody.reference_urls,
        task_id: requestBody.task_id || '(无)'
    });
    
    const response = await fetch(`${API_BASE_URL}/generate/image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody)
    });
    
    const result = await response.json();
    
    if (!result.success) {
        throw new Error(result.error || 'MJ 生成失败');
    }
    
    // ==================== 更新节点数据 ====================
    node.data.image = `${STATIC_BASE_URL}/${result.image_path}?t=${Date.now()}`;
    node.data.imageInfo = await extractImageInfo(node.data.image);
    
    // 🎯 关键：保存 task_id（两种节点都保存，用于后续操作）
    if (result.task_id) {
        node.config.taskId = result.task_id;
        node.data.mjTaskId = result.task_id;
        console.log(`✅ 保存任务ID: ${result.task_id}`);
    }
    
    // 保存按钮信息（可能用于 UI 显示）
    if (result.buttons) {
        node.data.mjButtons = result.buttons;
        console.log(`✅ 保存按钮: ${result.buttons.length} 个`);
    }
    
    // 添加到历史
    addToHistory(node.id, node.data.image, node.data.imageInfo);
    
    // 刷新 UI
    setTimeout(() => {
        refreshNodeUI(node.id);
    }, 100);
    
    console.log(`✅ [MJ] 完成: ${result.image_path}`);
    
    return result;
}
async function extractImageInfo(imagePath) {
    try {
        const img = new Image();
        img.crossOrigin = 'Anonymous';
        
        return new Promise((resolve) => {
            img.onload = async () => {
                let fileSize = 0;
                try {
                    const response = await fetch(imagePath, { method: 'HEAD' });
                    const contentLength = response.headers.get('content-length');
                    fileSize = contentLength ? parseInt(contentLength) : 0;
                } catch (e) {
                    console.warn('无法获取文件大小:', e);
                }
                
                resolve({
                    width: img.naturalWidth,
                    height: img.naturalHeight,
                    size: fileSize,
                    format: imagePath.split('.').pop().toLowerCase()
                });
            };
            
            img.onerror = () => {
                resolve({ width: 0, height: 0, size: 0, format: 'unknown' });
            };
            
            img.src = imagePath;
        });
    } catch (error) {
        console.error('提取图片信息失败:', error);
        return { width: 0, height: 0, size: 0, format: 'unknown' };
    }
}


function nuclearClearWorkflow() {
    console.log('💣 开始核弹级清除...');
    
    const container = document.getElementById('workflow-nodes');
    if (container) {
        container.innerHTML = '';
        console.log('  ✅ DOM 已清空');
    }
    
    const svg = document.getElementById('workflow-connections');
    if (svg) {
        svg.innerHTML = '';
        console.log('  ✅ SVG 连接线已清空');
    }
    
    // ✅ 重置数据
    tempWorkflowData = {
        nodes: {},
        connections: []
    };
    savedWorkflowData = null;
    workflowNodeCounter = 0;
    selectedWorkflowNode = null;
    generatedImagesHistory = [];
    
    console.log('  ✅ 数据结构已重置');
    
    isDraggingWorkflowNode = false;
    isConnectingWorkflow = false;
    workflowConnectStart = null;
    draggingImage = null;
    dragSourceNodeId = null;
    if (dragIndicator) {
        dragIndicator.remove();
        dragIndicator = null;
    }
    
    console.log('  ✅ 拖拽状态已清除');
    
    const historyPanel = document.getElementById('history-panel');
    if (historyPanel) {
        historyPanel.innerHTML = '<div class="text-xs text-zinc-400 text-center py-4">暂无历史记录</div>';
        console.log('  ✅ 历史面板已清空');
    }
    
    console.log('💣 核弹级清除完成！');
}



function updateCustomSize(nodeId) {
    const node = tempWorkflowData.nodes[nodeId];
    if (!node) return;
    
    const inputs = document.querySelectorAll(`#${nodeId} input[type="number"]`);
    if (inputs.length === 2) {
        const width = parseInt(inputs[0].value) || 1024;
        const height = parseInt(inputs[1].value) || 1024;
        
        node.config.customWidth = width;
        node.config.customHeight = height;
        node.data.value = `${width}x${height}`;
        
        hasUnsavedChanges = true;
    }
}

// ✅ 下载视频
function downloadVideo(videoUrl) {
    const a = document.createElement('a');
    a.href = videoUrl;
    a.download = videoUrl.split('/').pop();
    a.click();
}



// 清空工作流
function clearWorkflow() {
    if (!confirm('确定清空工作流？')) return;
    nuclearClearWorkflow();
}


// 文件上传（点击）
async function uploadToNode(nodeId, event) {
    const file = event.target.files[0];
    if (!file) return;
    
    if (!file.type.startsWith('image/')) {
        alert('请选择图片文件');
        return;
    }
    
    if (file.size > 10 * 1024 * 1024) {
        alert('图片不能超过 10MB');
        return;
    }
    
    await uploadImageToNode(nodeId, file);
    event.target.value = ''; // 清空，允许重复上传
}

// 文件拖放
async function handleNodeDrop(event, nodeId) {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.style.borderColor = '#52525b';
    
    const file = event.dataTransfer.files[0];
    if (!file) return;
    
    if (!file.type.startsWith('image/')) {
        alert('请选择图片文件');
        return;
    }
    
    await uploadImageToNode(nodeId, file);
}

// 通用上传逻辑
async function uploadImageToNode(nodeId, file) {
    const node = tempWorkflowData.nodes[nodeId];
    if (!node) return;
    
    console.log(`📤 上传到节点 ${nodeId}: ${file.name}`);
    
    try {
        updateNodeStatus(nodeId, 'running');
        
        const formData = new FormData();
        formData.append('file', file);
        
        const response = await fetch(`${API_BASE_URL}/upload/image`, {
            method: 'POST',
            body: formData
        });
        
        const result = await response.json();
        
        if (!result.success) {
            throw new Error(result.error || '上传失败');
        }
        
        // 更新节点数据
        node.data.image = result.url;
        node.data.imageInfo = await extractImageInfo(result.url);
        
        updateNodeStatus(nodeId, 'success');
        refreshNodeUI(nodeId);
        hasUnsavedChanges = true;
        
        console.log(`✅ 上传成功: ${result.url}`);
        
    } catch (error) {
        console.error('❌ 上传失败:', error);
        updateNodeStatus(nodeId, 'error');
        alert('上传失败: ' + error.message);
    }
}



// ==================== 工作流画布拖动 ====================
let isCanvasPanning = false;
let canvasPanStart = { x: 0, y: 0 };

// 初始化画布拖动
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

function initGlobalListeners() {
    if (isGlobalListenersInitialized) {
        console.log('⚠️ 全局监听器已初始化，跳过');
        return;
    }
    
    console.log('🎬 开始初始化全局监听器...');
    
    // ==================== 全局 mousemove ====================
    window.addEventListener('mousemove', (e) => {
        // 1. 节点拖拽
        if (isDraggingWorkflowNode && selectedWorkflowNode) {
            const node = tempWorkflowData.nodes[selectedWorkflowNode];
            const el = document.getElementById(selectedWorkflowNode);
            if (!node || !el) return;

            const coords = getCanvasCoordinates(e);
            
            node.x = coords.x - workflowDragOffset.x;
            node.y = coords.y - workflowDragOffset.y;

            node.x = Math.max(0, Math.min(9800, node.x));
            node.y = Math.max(0, Math.min(9900, node.y));

            el.style.left = node.x + 'px';
            el.style.top = node.y + 'px';

            renderWorkflowConnections();
            return;
        }
        
        // 2. 连线绘制
        if (isConnectingWorkflow && workflowConnectStart) {
            const svg = document.getElementById('workflow-connections');
            let tempLine = document.getElementById('temp-connection-line');
            
            const startNode = tempWorkflowData.nodes[workflowConnectStart.node];
            if (!startNode) return;
            
            const typeInfo = WORKFLOW_NODE_TYPES[startNode.type];
            const portIdx = workflowConnectStart.type === 'output' 
                ? typeInfo.outputs.indexOf(workflowConnectStart.port)
                : typeInfo.inputs.indexOf(workflowConnectStart.port);
            
            const x1 = workflowConnectStart.type === 'output' 
                ? startNode.x + 200 
                : startNode.x;
            const y1 = startNode.y + 40 + (portIdx * 30) + 6;
            
            const coords = getCanvasCoordinates(e);
            const x2 = coords.x;
            const y2 = coords.y;
            
            const dx = Math.abs(x2 - x1) / 2;
            const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
            
            if (!tempLine) {
                tempLine = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                tempLine.id = 'temp-connection-line';
                tempLine.setAttribute('stroke', '#10b981');
                tempLine.setAttribute('stroke-width', '3');
                tempLine.setAttribute('stroke-dasharray', '5,5');
                tempLine.setAttribute('fill', 'none');
                tempLine.setAttribute('pointer-events', 'none');
                svg.appendChild(tempLine);
            }
            tempLine.setAttribute('d', path);
        }

        
    });

    // ==================== 全局 mouseup ====================
    window.addEventListener('mouseup', (e) => {
        // 1. 结束连线
        if (isConnectingWorkflow && workflowConnectStart) {
            const tempLine = document.getElementById('temp-connection-line');
            if (tempLine) tempLine.remove();
            
            const targetPort = e.target.closest('.workflow-port');
            
            if (targetPort) {
                const targetNodeId = targetPort.dataset.nodeId;
                const targetPortName = targetPort.dataset.port;
                const targetType = targetPort.classList.contains('input') ? 'input' : 'output';
                
                if (workflowConnectStart.type === 'output' && targetType === 'input') {
                    if (workflowConnectStart.port === targetPortName || 
                        workflowConnectStart.port === 'image' || 
                        targetPortName === 'reference') {
                        
                        // ✅ 关键修复：参考图端口允许多选
                        if (targetPortName !== 'reference') {
                            // 非参考端口：删除旧连线（单选）
                            tempWorkflowData.connections = tempWorkflowData.connections.filter(
                                c => !(c.to.node === targetNodeId && c.to.port === targetPortName)
                            );
                        } else {
                            // 参考端口：只删除完全相同的连线（允许多选）
                            tempWorkflowData.connections = tempWorkflowData.connections.filter(
                                c => !(c.from.node === workflowConnectStart.node && 
                                    c.to.node === targetNodeId && 
                                    c.to.port === targetPortName)
                            );
                        }
                        
                        tempWorkflowData.connections.push({
                            from: { node: workflowConnectStart.node, port: workflowConnectStart.port },
                            to: { node: targetNodeId, port: targetPortName }
                        });
                        
                        hasUnsavedChanges = true; // ✅ 标记未保存
                        
                        renderWorkflowConnections();
                        
                        const targetNode = tempWorkflowData.nodes[targetNodeId];
                        if (targetNode && targetNode.type === 'image') {
                            refreshNodeUI(targetNodeId);
                        }
                        
                        console.log(`✅ 连接成功 (${targetPortName === 'reference' ? '参考图-多选' : '普通端口'})`);
                    }
                } else if (workflowConnectStart.type === 'input' && targetType === 'output') {
                    if (workflowConnectStart.port === targetPortName || 
                        targetPortName === 'image' || 
                        workflowConnectStart.port === 'reference') {
                        
                        // ✅ 反向连线时也支持参考图多选
                        if (workflowConnectStart.port !== 'reference') {
                            tempWorkflowData.connections = tempWorkflowData.connections.filter(
                                c => !(c.to.node === workflowConnectStart.node && c.to.port === workflowConnectStart.port)
                            );
                        } else {
                            tempWorkflowData.connections = tempWorkflowData.connections.filter(
                                c => !(c.from.node === targetNodeId && 
                                    c.to.node === workflowConnectStart.node && 
                                    c.to.port === workflowConnectStart.port)
                            );
                        }
                        
                        tempWorkflowData.connections.push({
                            from: { node: targetNodeId, port: targetPortName },
                            to: { node: workflowConnectStart.node, port: workflowConnectStart.port }
                        });
                        
                        hasUnsavedChanges = true; // ✅ 标记未保存
                        
                        renderWorkflowConnections();
                        
                        console.log(`✅ 反向连接成功 (${workflowConnectStart.port === 'reference' ? '参考图-多选' : '普通端口'})`);
                    }
                }
            }
            
            isConnectingWorkflow = false;
            workflowConnectStart = null;
        }
        
        // 2. 结束节点拖拽（重置 zIndex + ✅ 标记未保存）
        if (isDraggingWorkflowNode && selectedWorkflowNode) {
            const el = document.getElementById(selectedWorkflowNode);
            if (el) {
                el.style.zIndex = '10';
            }
            isDraggingWorkflowNode = false;
            hasUnsavedChanges = true; // ✅ 移动节点也标记未保存
            renderWorkflowConnections();
        }

        // 3. 强制清理拖拽指示器
        if (dragIndicator && !e.target.closest('.workflow-node')) {
            cleanupDrag();
        }
    });


    window.addEventListener('beforeunload', (e) => {
        if (hasUnsavedChanges) {
            e.preventDefault();
            e.returnValue = '您的工作流尚未保存，确定要离开吗？';
            return e.returnValue;
        }
    });
    
    isGlobalListenersInitialized = true;
    console.log('✅ 全局监听器已初始化');
}



document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const tabName = btn.dataset.tab;
        
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        
        document.querySelectorAll('.tab-content').forEach(content => {
            content.classList.add('hidden');
            content.classList.remove('active');
        });
        
        const activeTab = document.getElementById(`tab-${tabName}`);
        activeTab.classList.remove('hidden');
        activeTab.classList.add('active');
        
        // ✅ 画布Tab初始化
        if (tabName === 'canvas') {
            setTimeout(() => {
                initCanvasPan();
                initNodeContextMenu(); // ✅ 现在有防重复保护了
            }, 100);
        }
    });
});
function initNodeContextMenu() {
    if (isContextMenuInitialized) {
        console.log('⚠️ 右键菜单已初始化，跳过');
        return;
    }
    
    const workflowNodes = document.getElementById('workflow-nodes');
    if (!workflowNodes) {
        console.warn('⚠️ 工作流容器未找到');
        return;
    }
    
    workflowNodes.addEventListener('dblclick', (e) => {
        // 只在空白处触发
        if (e.target.id !== 'workflow-nodes') return;
        
        // ✅ 直接使用已有的坐标转换函数
        const coords = getCanvasCoordinates(e);
        
        // 创建菜单
        const menu = document.createElement('div');
        menu.id = 'node-context-menu';
        menu.style.cssText = `
            position: fixed;
            left: ${e.clientX}px;
            top: ${e.clientY}px;
            background: #27272a;
            border: 1px solid #3f3f46;
            border-radius: 8px;
            padding: 8px;
            z-index: 10000;
            box-shadow: 0 4px 12px rgba(0,0,0,0.5);
        `;
        
        menu.innerHTML = `
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: white; font-size: 13px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('text', ${coords.x}, ${coords.y})">
                📝 文本节点
            </div>
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: white; font-size: 13px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('size', ${coords.x}, ${coords.y})">
                📐 尺寸节点
            </div>
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: white; font-size: 13px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('imageInput', ${coords.x}, ${coords.y})">
                🖼️ 图像节点
            </div>
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: white; font-size: 13px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('image', ${coords.x}, ${coords.y})">
                🎨 图像生成
            </div>
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: #c4b5fd; font-size: 13px; border-top: 1px solid #3f3f46; margin-top: 4px; padding-top: 8px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('mj-imagine', ${coords.x}, ${coords.y})">
                🎨 MJ 生成
            </div>
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: #ec4899; font-size: 13px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('mj-action', ${coords.x}, ${coords.y})">
                🎛️ MJ 操作
            </div>
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: white; font-size: 13px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('grid-split', ${coords.x}, ${coords.y})">
                🔲 宫格切分
            </div>
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: #06b6d4; font-size: 13px; border-top: 1px solid #3f3f46; margin-top: 4px; padding-top: 8px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('cf-image', ${coords.x}, ${coords.y})">
                ☁️ CF 图片
            </div>
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: #8b5cf6; font-size: 13px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('cf-video', ${coords.x}, ${coords.y})">
                ☁️ CF 视频
            </div>
            <div style="cursor: pointer; padding: 8px 12px; border-radius: 4px; color: #14b8a6; font-size: 13px; border-top: 1px solid #3f3f46; margin-top: 4px; padding-top: 8px;" 
                onmouseover="this.style.background='#3f3f46'" 
                onmouseout="this.style.background='transparent'"
                onclick="createNodeAtPosition('comfyui-upscale', ${coords.x}, ${coords.y})">
                🔍 ComfyUI 放大
            </div>
        `;
        
        document.body.appendChild(menu);
        
        // 点击其他地方关闭菜单
        setTimeout(() => {
            document.addEventListener('click', function closeMenu() {
                menu.remove();
                document.removeEventListener('click', closeMenu);
            });
        }, 100);
    });
    
    isContextMenuInitialized = true;
    console.log('✅ 右键菜单已初始化');
}


function removeImageFromNode(nodeId) {
    const node = tempWorkflowData.nodes[nodeId];  // ✅
    if (node) {
        node.data.image = null;
        node.data.imageInfo = null;
        refreshNodeUI(nodeId);
    }
}

// ==================== 坐标转换工具 ====================
function getCanvasCoordinates(e) {
    // 明确指向带滚动的画布容器
    const container = document.querySelector('#tab-canvas .flex-1.glass-panel') || 
                    document.querySelector('#tab-canvas .flex-1');
    if (!container) return { x: e.clientX, y: e.clientY };
    
    const rect = container.getBoundingClientRect();
    return {
        // 鼠标位置 - 容器左边距 + 容器滚动距离
        x: (e.clientX - rect.left) + container.scrollLeft,
        y: (e.clientY - rect.top) + container.scrollTop
    };
}
function createNodeAtPosition(type, x, y) {
    const id = `wf-node-${++workflowNodeCounter}`;
    
    let defaultConfig = {};
    let defaultData = { value: '' };
    
    if (type === 'size') {
        defaultData.value = '16:9';  // ✅ 默认横屏
    } else if (type === 'mj-imagine') {
        defaultConfig = {
            model: 'midjourney',
            mjAction: 'imagine'
        };
    } else if (type === 'mj-action') {
        defaultConfig = {
            model: 'midjourney',
            mjAction: 'upsample',
            taskId: '',
            buttonIndex: 1
        };
    } else if (type === 'image') {
        defaultConfig = {
            model: 'sora-image'
        };
    }
    
    const node = {
        id, type, x, y,
        data: defaultData,
        config: defaultConfig
    };
    
    tempWorkflowData.nodes[id] = node;
    renderWorkflowNode(node);
    
    console.log(`✅ 在 (${x}, ${y}) 创建节点: ${type}`);
}
function exitCanvas() {
    document.querySelector('[data-tab="script"]').click();
}

function showImagePreview(src) {
    console.log('🔍 预览图片:', src);  // ✅ 添加调试
    const modal = document.getElementById('image-preview-modal');
    const img = document.getElementById('image-preview-img');
    if (modal && img) {
        img.src = src;
        modal.style.display = 'flex';
    }
}

function hideImagePreview() {
    const modal = document.getElementById('image-preview-modal');
    if (modal) {
        modal.style.display = 'none';
    }
}
// 终端相关
function toggleTerminal() {
    const panel = document.getElementById('terminal-panel');
    if (panel.style.display === 'none' || !panel.style.display) {
        panel.style.display = 'flex';
    } else {
        panel.style.display = 'none';
    }
}

function logToTerminal(message, type = 'info') {
    const content = document.getElementById('terminal-content');
    const time = new Date().toLocaleTimeString();
    
    let color = '#e4e4e7';
    let icon = 'ℹ️';
    
    if (type === 'success') {
        color = '#10b981';
        icon = '✅';
    } else if (type === 'error') {
        color = '#ef4444';
        icon = '❌';
    } else if (type === 'warning') {
        color = '#f59e0b';
        icon = '⚠️';
    }
    
    const line = document.createElement('div');
    line.innerHTML = `<span style="color:#71717a">[${time}]</span> <span style="color:${color}">${icon} ${message}</span>`;
    content.appendChild(line);
    content.scrollTop = content.scrollHeight;
}

// ==================== 通用图片渲染函数 ====================
function renderNodeImage(node, maxHeight = '150px') {
    if (!node.data.image) {
        return `
            <div style="
                padding: 30px 20px; 
                text-align: center; 
                background: #18181b; 
                border-radius: 6px; 
                border: 2px dashed #3f3f46;
                cursor: pointer;
            " 
            title="双击其他节点的图片，然后点击这里">
                <div class="text-xs text-zinc-400">等待图片...</div>
            </div>
        `;
    }
    
    const imageSrc = node.data.image.split('?')[0] + '?t=' + Date.now();
    const historyCount = (node.data.imageHistory || []).length;
    const hasHistory = historyCount > 0;
    
    return `
        <div style="position: relative;">
            <img 
                src="${node.data.image}" 
                draggable="false"
                class="w-full rounded mt-2" 
                style="max-height: ${maxHeight}; object-fit: cover; cursor: pointer;"
                ondblclick="startImageDrag(event, '${node.id}')"
                title="双击拖拽到其他节点"
            />
            <div style="position: absolute; top: 8px; right: 8px; z-index: 100; display: flex; gap: 4px;">
                ${hasHistory ? `
                    <button 
                        onclick="event.stopPropagation(); showImageHistory('${node.id}');"
                        style="
                            background: rgba(139, 92, 246, 0.9); 
                            color: white; 
                            padding: 6px 10px; 
                            border-radius: 4px; 
                            font-size: 11px; 
                            border: none; 
                            cursor: pointer;
                            font-weight: 600;
                        "
                        title="查看历史图片 (${historyCount} 张)"
                    >📚 ${historyCount}</button>
                ` : ''}
                <button 
                    onclick="event.stopPropagation(); showImagePreview('${node.data.image.split('?')[0]}');"
                    style="background: rgba(0,0,0,0.8); color: white; padding: 6px 10px; border-radius: 4px; font-size: 11px; border: none; cursor: pointer;"
                >🔍</button>
                <button 
                    onclick="event.stopPropagation(); removeImageFromNode('${node.id}')"
                    style="background: rgba(239,68,68,0.9); color: white; padding: 6px 10px; border-radius: 4px; font-size: 11px; border: none; cursor: pointer;"
                >✕</button>
            </div>
            ${node.data.imageInfo ? `
                <div style="text-align: center; font-size: 11px; color: #a1a1aa; margin-top: 4px; padding: 4px; background: rgba(0,0,0,0.3); border-radius: 4px;">
                    ${node.data.imageInfo.width} × ${node.data.imageInfo.height}
                </div>
            ` : ''}
        </div>
    `;
}

function showImageHistory(nodeId) {
    const node = tempWorkflowData.nodes[nodeId];
    if (!node) return;
    
    const history = node.data.imageHistory || [];
    const currentImage = node.data.image;
    
    if (history.length === 0) {
        alert('没有历史图片');
        return;
    }
    
    const modal = document.getElementById('image-history-modal');
    const content = document.getElementById('image-history-content');
    
    // 构建历史图片网格（包含当前图片）
    const allImages = [
        // 当前图片
        {
            image: currentImage,
            imageInfo: node.data.imageInfo,
            taskId: node.config?.taskId,
            mjTaskId: node.data?.mjTaskId,
            timestamp: Date.now(),
            source: 'current',
            isCurrent: true
        },
        // 历史图片（倒序，最新的在前）
        ...history.slice().reverse()
    ];
    
    content.innerHTML = allImages.map((item, index) => {
        const isCurrent = item.isCurrent;
        const sourceLabel = item.source === 'drag' ? '拖拽' : 
                        item.source === 'generate' ? '生成' : '当前';
        const time = new Date(item.timestamp).toLocaleString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
        
        // ✅ 修复：正确计算历史索引
        // index=0 是当前图，index=1 对应 history[length-1]，index=2 对应 history[length-2]
        const historyIndex = isCurrent ? -1 : (history.length - index);
        
        return `
            <div style="
                background: ${isCurrent ? '#3f3f46' : '#18181b'};
                border: 2px solid ${isCurrent ? '#8b5cf6' : '#3f3f46'};
                border-radius: 12px;
                overflow: hidden;
                cursor: ${isCurrent ? 'default' : 'pointer'};
                transition: all 0.2s;
                position: relative;
            "
            onmouseover="if (!${isCurrent}) { this.style.borderColor='#6366f1'; this.style.transform='scale(1.02)'; }"
            onmouseout="if (!${isCurrent}) { this.style.borderColor='#3f3f46'; this.style.transform='scale(1)'; }"
            ${isCurrent ? '' : `onclick="switchToHistoryImage('${nodeId}', ${historyIndex})"`}
            title="${isCurrent ? '当前图片' : '点击切换到此图片'}"
            >
                ${isCurrent ? `
                    <div style="
                        position: absolute;
                        top: 8px;
                        right: 8px;
                        background: #8b5cf6;
                        color: white;
                        padding: 4px 8px;
                        border-radius: 4px;
                        font-size: 10px;
                        font-weight: 700;
                        z-index: 10;
                    ">当前</div>
                ` : ''}
                
                <img src="${item.image}" style="
                    width: 100%;
                    height: 200px;
                    object-fit: cover;
                "/>
                
                <div style="padding: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                        <span style="
                            background: ${item.source === 'generate' ? '#10b981' : item.source === 'drag' ? '#6366f1' : '#8b5cf6'};
                            color: white;
                            padding: 2px 6px;
                            border-radius: 3px;
                            font-size: 10px;
                            font-weight: 600;
                        ">${sourceLabel}</span>
                        <span style="color: #71717a; font-size: 10px;">${time}</span>
                    </div>
                    
                    ${item.imageInfo ? `
                        <div style="color: #a1a1aa; font-size: 11px; margin-top: 4px;">
                            ${item.imageInfo.width} × ${item.imageInfo.height}
                        </div>
                    ` : ''}
                    
                    ${item.taskId ? `
                        <div style="
                            color: #c4b5fd;
                            font-size: 9px;
                            margin-top: 4px;
                            font-family: monospace;
                            overflow: hidden;
                            text-overflow: ellipsis;
                            white-space: nowrap;
                        " title="${item.taskId}">
                            🎯 ${item.taskId.substring(0, 12)}...
                        </div>
                    ` : ''}
                </div>
            </div>
        `;
    }).join('');
    
    modal.style.display = 'block';
    
    console.log(`📚 显示历史画廊: ${allImages.length} 张图片`);
}

function closeImageHistory(event) {
    // 点击背景或关闭按钮时关闭
    if (!event || event.target.id === 'image-history-modal' || event.type === 'click') {
        document.getElementById('image-history-modal').style.display = 'none';
    }
}

function switchToHistoryImage(nodeId, historyIndex) {
    const node = tempWorkflowData.nodes[nodeId];
    if (!node) return;
    
    const history = node.data.imageHistory || [];
    
    console.log(`🔄 切换到历史图片，索引: ${historyIndex}, 总数: ${history.length}`);
    
    // ✅ 修复：historyIndex 现在是实际的数组索引
    if (historyIndex < 0 || historyIndex >= history.length) {
        console.error(`❌ 无效的历史索引: ${historyIndex}`);
        return;
    }
    
    const selectedImage = history[historyIndex];
    
    console.log(`✅ 选中图片:`, selectedImage);
    
    // ✅ 把当前图片也保存到历史（避免丢失）
    if (node.data.image) {
        const currentAlreadyExists = history.some(h => h.image === node.data.image);
        
        if (!currentAlreadyExists) {
            history.push({
                image: node.data.image,
                imageInfo: node.data.imageInfo,
                taskId: node.config?.taskId,
                mjTaskId: node.data?.mjTaskId,
                timestamp: Date.now(),
                source: 'switched'  // 标记为切换出去的
            });
            console.log(`📚 当前图片已保存到历史`);
        }
    }
    
    // 切换到选中的图片
    node.data.image = selectedImage.image;
    node.data.imageInfo = selectedImage.imageInfo;
    
    if (selectedImage.taskId !== undefined) {
        node.config.taskId = selectedImage.taskId;
    }
    if (selectedImage.mjTaskId !== undefined) {
        node.data.mjTaskId = selectedImage.mjTaskId;
    }
    
    // 刷新节点 UI
    refreshNodeUI(nodeId);
    
    // 关闭弹窗
    closeImageHistory();
    
    console.log('✅ 图片已切换');
}

// ESC 键关闭弹窗
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const modal = document.getElementById('image-history-modal');
        if (modal.style.display === 'block') {
            closeImageHistory();
        }
    }
});

// 覆盖 console.log
const originalLog = console.log;
console.log = function(...args) {
    originalLog.apply(console, args);
    const message = args.join(' ');
    if (message.includes('✅')) {
        logToTerminal(message, 'success');
    } else if (message.includes('❌')) {
        logToTerminal(message, 'error');
    } else if (message.includes('⚠️')) {
        logToTerminal(message, 'warning');
    } else {
        logToTerminal(message, 'info');
    }
};

function toggleNodeSelection(nodeId, checked) {
    const node = tempWorkflowData.nodes[nodeId];  // ✅
    if (node) {
        node.selected = checked;
        const el = document.getElementById(nodeId);
        if (el) {
            el.style.boxShadow = checked ? '0 0 0 3px #8b5cf6' : 'none';
        }
    }
}

document.addEventListener('keydown', (e) => {
    // ESC 取消拖拽
    if (e.key === 'Escape' && draggingImage) {
        cleanupDrag();
        console.log('❌ 取消拖拽');
    }
});

async function splitGridImage(nodeId) {
    const node = tempWorkflowData.nodes[nodeId];
    if (!node || !node.data.sourceImage || !node.config.gridType) {
        alert('请先拖入图片并选择宫格数');
        return;
    }
    
    console.log(`🔲 开始切分: ${nodeId}`);
    updateNodeStatus(nodeId, 'running');
    
    try {
        const sourcePath = node.data.sourceImage.replace(`${STATIC_BASE_URL}/`, '').split('?')[0];
        
        const response = await fetch(`${API_BASE_URL}/grid/split`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                source_path: sourcePath,
                grid_type: node.config.gridType,
                node_id: nodeId,  // ✅ 传入节点ID
                project_id: currentProject?.id  // ✅ 传入工程ID
            })
        });
        
        const result = await response.json();
        
        if (!result.success) {
            throw new Error(result.error || '切分失败');
        }
        
        node.data.splitResults = result.results;
        updateNodeStatus(nodeId, 'success');
        refreshNodeUI(nodeId);
        hasUnsavedChanges = true;
        
        console.log(`✅ 切分完成: ${result.results.length} 张图片`);
        console.log(`📂 保存路径: images/${currentProject?.id || 'temp'}/grid_splits/${nodeId}/`);
        
    } catch (error) {
        console.error('❌ 切分失败:', error);
        updateNodeStatus(nodeId, 'error');
        alert('切分失败: ' + error.message);
    }
}

async function runComfyUIUpscale(node) {
    if (!node.data.sourceImage) {
        throw new Error('请先拖入图片');
    }
    
    const mode = node.config.upscaleMode || 'local';
    console.log(`🔍 开始放大 (${mode}): ${node.id}`);
    
    const requestBody = {
        source_image: node.data.sourceImage,
        node_id: node.id
    };
    
    // ✅ 云端模式添加倍数参数
    if (mode === 'cloud') {
        requestBody.scale = node.config.scale || 4;
    }
    
    const endpoint = mode === 'local' ? '/comfyui/upscale' : '/cloud/upscale';
    
    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody)
    });
    
    const result = await response.json();
    
    if (!result.success) {
        throw new Error(result.error || '放大失败');
    }
    
    // 保存历史
    if (!node.data.imageHistory) node.data.imageHistory = [];
    if (node.data.image) {
        node.data.imageHistory.push({
            image: node.data.image,
            imageInfo: node.data.imageInfo,
            timestamp: Date.now(),
            source: 'generate'
        });
    }
    
    node.data.image = result.image_url;
    node.data.imageInfo = await extractImageInfo(result.image_url);
    
    addToHistory(node.id, node.data.image, node.data.imageInfo);
    
    setTimeout(() => {
        refreshNodeUI(node.id);
    }, 100);
    
    console.log(`✅ 放大完成 (${mode})`);
    
    return result;
}


async function init() {
    try {
        UI.showLoading();
        
        console.log('🚀 开始初始化...');
        
        projects = await API.getProjects();
        console.log(`📋 获取到 ${projects.length} 个工程:`, projects);
        
        UI.renderProjectList();
        
        if (projects.length > 0) {
            console.log(`📂 加载第一个工程: ${projects[0].id}`);
            currentProject = await API.getProject(projects[0].id);
            console.log('✅ 工程数据加载完成:', currentProject);
            UI.renderProject();
        } else {
            console.log('⚠️ 没有工程');
        }
        
        Canvas.init();
        
        // ✅ 只初始化一次全局监听器
        initGlobalListeners();
        
        // ✅ 画布拖动在切换 Tab 时初始化
        setTimeout(() => {
            initCanvasPan();
        }, 500);
        
        console.log('✅ 初始化完成');
        
    } catch (error) {
        console.error('❌ 初始化失败:', error);
        alert('初始化失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
}






// ✅ 页面加载完成后自动初始化
if (document.readyState === 'loading') {
    // DOM 还在加载
    document.addEventListener('DOMContentLoaded', () => {
        console.log('📱 DOMContentLoaded 触发');
        init();
    });
} else {
    // DOM 已经加载完成
    console.log('📱 DOM 已就绪，立即初始化');
    init();
}

// ✅ 双保险：延迟执行
setTimeout(() => {
    if (projects.length === 0) {
        console.log('🔄 延迟初始化检查...');
        init();
    }
}, 500);

