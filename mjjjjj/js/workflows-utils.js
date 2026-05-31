
// 图片相关函数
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
    
    const historyCount = (node.data.imageHistory || []).length;
    const hasHistory = historyCount > 0;
    
    // ✅ 检查是否应该显示连线图片按钮（排除 MJ 节点）
    const showIncomingButton = !['mj-imagine', 'mj-action'].includes(node.type);
    
    // ✅ 获取连线参考图数量
    const incomingImages = showIncomingButton ? collectIncomingImages(node.id, 'reference') : [];
    const hasIncoming = incomingImages.length > 0;
    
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
                
                ${hasIncoming ? `
                    <button 
                        onclick="event.stopPropagation(); toggleIncomingImages('${node.id}');"
                        style="
                            background: rgba(99, 102, 241, 0.9); 
                            color: white; 
                            padding: 6px 10px; 
                            border-radius: 4px; 
                            font-size: 11px; 
                            border: none; 
                            cursor: pointer;
                            font-weight: 600;
                        "
                        title="查看连线参考图 (${incomingImages.length} 张)"
                    >📎 ${incomingImages.length}</button>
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
            
            ${hasIncoming ? `
                <!-- ✅ 连线参考图折叠面板（放在图片信息下方）-->
                <div id="${node.id}-incoming-images" style="
                    display: none;
                    margin-top: 8px;
                    padding: 8px;
                    background: #18181b;
                    border: 1px solid #3f3f46;
                    border-radius: 6px;
                ">
                    <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px;">
                        ${incomingImages.map(img => `
                            <div style="
                                position: relative; 
                                width: 100%;
                                height: 80px;
                                overflow: hidden; 
                                border-radius: 4px; 
                                border: 1px solid #52525b;
                                background: #09090b;
                            ">
                                <img 
                                    src="${img.url}" 
                                    style="
                                        width: 100%; 
                                        height: 100%; 
                                        object-fit: cover;
                                    "
                                />
                                <button 
                                    onclick="event.stopPropagation(); showImagePreview('${img.url}')"
                                    style="
                                        position: absolute;
                                        top: 2px;
                                        right: 2px;
                                        background: rgba(0,0,0,0.8);
                                        color: white;
                                        border: none;
                                        padding: 2px 4px;
                                        border-radius: 3px;
                                        font-size: 10px;
                                        cursor: pointer;
                                        z-index: 10;
                                    "
                                >🔍</button>
                                <div style="
                                    position: absolute;
                                    bottom: 0;
                                    left: 0;
                                    right: 0;
                                    background: linear-gradient(transparent, rgba(0,0,0,0.8));
                                    color: white;
                                    font-size: 9px;
                                    padding: 4px 2px 2px;
                                    text-align: center;
                                    overflow: hidden;
                                    text-overflow: ellipsis;
                                    white-space: nowrap;
                                ">${img.nodeName}</div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            ` : ''}
        </div>
    `;
}
function showImagePreview(src) {
    console.log('🔍 预览图片:', src);
    const modal = document.getElementById('image-preview-modal');
    const img = document.getElementById('image-preview-img');
    
    // ✅ 添加安全检查
    if (!modal || !img) {
        console.warn('⚠️ 图片预览弹窗元素不存在');
        return;
    }
    
    img.src = src;
    modal.style.display = 'flex';
}
function hideImagePreview() {
    const modal = document.getElementById('image-preview-modal');
    if (modal) {  // ✅ 安全检查
        modal.style.display = 'none';
    }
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

// 连接参考图相关函数
function collectIncomingImages(nodeId, portName = 'reference') {
    const connections = tempWorkflowData.connections.filter(
        c => c.to.node === nodeId && c.to.port === portName
    );
    
    console.log(`[collectIncomingImages] ${nodeId}:${portName} - 找到 ${connections.length} 个连接`);
    
    const images = [];
    connections.forEach(conn => {
        const sourceNode = tempWorkflowData.nodes[conn.from.node];
        console.log(`  - 源节点: ${conn.from.node}, 类型: ${sourceNode?.type}, 有图片: ${!!sourceNode?.data?.image}`);
        
        if (sourceNode?.data?.image) {
            images.push({
                url: sourceNode.data.image,
                nodeId: sourceNode.id,
                nodeName: WORKFLOW_NODE_TYPES[sourceNode.type]?.name || sourceNode.id
            });
        }
    });
    
    console.log(`  ✅ 收集到 ${images.length} 张图片`);
    return images;
}
function renderIncomingImagesPanel(nodeId, portName = 'reference') {
    const images = collectIncomingImages(nodeId, portName);
    
    return `
        <div id="${nodeId}-incoming-images" style="
            display: none;
            margin-top: 0;
            padding: 8px;
            background: #18181b;
            border: 1px solid #3f3f46;
            border-radius: 6px;
        ">
            <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px;">
                ${images.map(img => `
                    <div style="position: relative; aspect-ratio: 1; overflow: hidden; border-radius: 4px; border: 1px solid #52525b;">
                        <img src="${img.url}" style="width: 100%; height: 100%; object-fit: cover;"/>
                        <button 
                            onclick="event.stopPropagation(); showImagePreview('${img.url}')"
                            style="
                                position: absolute;
                                top: 2px;
                                right: 2px;
                                background: rgba(0,0,0,0.8);
                                color: white;
                                border: none;
                                padding: 2px 4px;
                                border-radius: 3px;
                                font-size: 10px;
                                cursor: pointer;
                                z-index: 10;
                            "
                        >🔍</button>
                        <div style="
                            position: absolute;
                            bottom: 0;
                            left: 0;
                            right: 0;
                            background: linear-gradient(transparent, rgba(0,0,0,0.8));
                            color: white;
                            font-size: 9px;
                            padding: 4px 2px 2px;
                            text-align: center;
                            overflow: hidden;
                            text-overflow: ellipsis;
                            white-space: nowrap;
                        ">${img.nodeName}</div>
                    </div>
                `).join('')}
            </div>
        </div>
    `;
}

function toggleIncomingImages(nodeId) {
    const panel = document.getElementById(`${nodeId}-incoming-images`);
    if (panel) {
        panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
    }
}

// 脱拽相关函数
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
            if (targetNodeData.type === 'veo-video') {
                if (!targetNodeData.data.referenceImages) {
                    targetNodeData.data.referenceImages = [];
                }
                
                // 最多3张参考图
                if (targetNodeData.data.referenceImages.length < 3) {
                    targetNodeData.data.referenceImages.push(draggingImage);
                    refreshNodeUI(targetNodeId);
                    hasUnsavedChanges = true;
                    console.log(`✅ 参考图已添加: ${targetNodeId} (${targetNodeData.data.referenceImages.length}/3)`);
                } else {
                    alert('最多只能添加3张参考图');
                }
                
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
function cleanupDrag() {
    if (dragIndicator) {
        dragIndicator.remove();
        dragIndicator = null;
    }
    draggingImage = null;
    dragSourceNodeId = null;
    
    console.log('🧹 拖拽状态已清理');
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
// 上传相关函数
async function uploadImageToNode(nodeId, file) {
    const node = tempWorkflowData.nodes[nodeId];
    if (!node) return;
    
    console.log(`📤 上传到节点 ${nodeId}: ${file.name}`);
    
    try {
        updateNodeStatus(nodeId, 'running');
        
        const formData = new FormData();
        formData.append('image', file);
        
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
// 节点 UI 相关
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
function removeImageFromNode(nodeId) {
    const node = tempWorkflowData.nodes[nodeId];  // ✅
    if (node) {
        node.data.image = null;
        node.data.imageInfo = null;
        refreshNodeUI(nodeId);
    }
}
function removeVeoReference(nodeId, index) {
    const node = tempWorkflowData.nodes[nodeId];
    if (!node || !node.data.referenceImages) return;
    
    node.data.referenceImages.splice(index, 1);
    refreshNodeUI(nodeId);
    hasUnsavedChanges = true;
    
    console.log(`🗑️ 删除参考图 ${index}`);
}
// 工具函数
function downloadVideo(videoUrl) {
    const a = document.createElement('a');
    a.href = videoUrl;
    a.download = videoUrl.split('/').pop();
    a.click();
}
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
// 历史面板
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


console.log('✅ workflow-utils.js 已加载');
console.log('   collectIncomingImages:', typeof collectIncomingImages);
console.log('   renderIncomingImagesPanel:', typeof renderIncomingImagesPanel);
console.log('   toggleIncomingImages:', typeof toggleIncomingImages);