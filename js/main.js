// ==================== 辅助函数 ====================
function exitCanvas() {
    document.querySelector('[data-tab="script"]').click();
}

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
// ==================== 事件监听器 ====================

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
        
        if (tabName === 'canvas') {
            setTimeout(() => {
                initGlobalListeners();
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
        
        console.log('🔄 切换工程，清空画布...');
        nuclearClearWorkflow();
        
        await new Promise(resolve => setTimeout(resolve, 100));
        
        console.log(`📂 加载工程: ${projectId}`);
        currentProject = await API.getProject(projectId);
        UI.renderProject();
        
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
            console.log('📥 收到生成结果:', result);
            
            try {
                if (result && result.project_id) {
                    console.log('🔄 重新加载工程:', result.project_id);
                    currentProject = await API.getProject(result.project_id);
                } else if (result && result.id) {
                    console.log('✅ 直接使用返回的工程对象');
                    currentProject = result;
                } else {
                    console.log('🔄 未收到数据，重新加载当前工程');
                    currentProject = await API.getProject(currentProject.id);
                }
                
                UI.renderProject();
                nuclearClearWorkflow();
                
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

const SETTINGS_FIELD_MAP = {
    public_base_url: 'settings-public-base-url',
    default_llm_provider: 'llm-provider-select',
    deepseek_api_key: 'settings-deepseek-api-key',
    grsai_api_key: 'settings-grsai-api-key',
    yunwu_gemini_api_key: 'settings-yunwu-gemini-api-key',
    yunwu_mj_api_key: 'settings-yunwu-mj-api-key',
    poloai_api_key: 'settings-poloai-api-key',
    image_upload_server: 'settings-image-upload-server',
    grsai_host: 'settings-grsai-host',
    yunwu_host: 'settings-yunwu-host',
    poloai_host: 'settings-poloai-host',
    cloud_comfyui_base: 'settings-cloud-comfyui-base',
    local_comfyui_url: 'settings-local-comfyui-url',
    comfyui_input_dir: 'settings-comfyui-input-dir',
    comfyui_output_dir: 'settings-comfyui-output-dir'
};

const SECRET_SETTING_FIELDS = new Set([
    'deepseek_api_key',
    'grsai_api_key',
    'yunwu_gemini_api_key',
    'yunwu_mj_api_key',
    'poloai_api_key'
]);

async function openSettingsModal() {
    try {
        UI.showLoading();
        const settings = await API.getSettings();
        Object.entries(SETTINGS_FIELD_MAP).forEach(([key, id]) => {
            const el = document.getElementById(id);
            if (!el) return;
            const value = settings[key];
            if (SECRET_SETTING_FIELDS.has(key)) {
                el.value = '';
                el.placeholder = value && value.has_value ? `${value.masked}，留空则保持原值` : '未配置';
            } else {
                el.value = value || '';
            }
        });
        document.getElementById('settings-modal').classList.remove('hidden');
    } catch (error) {
        alert('加载配置失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
}

function collectSettingsForm() {
    const payload = {};
    Object.entries(SETTINGS_FIELD_MAP).forEach(([key, id]) => {
        const el = document.getElementById(id);
        if (!el) return;
        const value = el.value.trim();
        if (SECRET_SETTING_FIELDS.has(key) && !value) return;
        payload[key] = value;
    });
    payload.default_llm_provider = document.getElementById('llm-provider-select').value;
    return payload;
}

// API settings
document.getElementById('settings-btn').addEventListener('click', openSettingsModal);

document.getElementById('cancel-settings-btn').addEventListener('click', () => {
    document.getElementById('settings-modal').classList.add('hidden');
});

document.getElementById('confirm-settings-btn').addEventListener('click', async () => {
    try {
        UI.showLoading();
        await API.updateSettings(collectSettingsForm());
        document.getElementById('settings-modal').classList.add('hidden');
        alert('配置已保存');
    } catch (error) {
        alert('保存配置失败: ' + error.message);
    } finally {
        UI.hideLoading();
    }
});

// ==================== 终端日志覆盖 ====================


// ==================== 键盘事件 ====================
document.addEventListener('keydown', (e) => {
    // ESC 取消拖拽
    if (e.key === 'Escape' && draggingImage) {
        cleanupDrag();
        console.log('❌ 取消拖拽');
    }
    
    // ESC 关闭历史弹窗
    const modal = document.getElementById('image-history-modal');
    if (e.key === 'Escape' && modal.style.display === 'block') {
        closeImageHistory();
    }
});

// ==================== 初始化 ====================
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
        initGlobalListeners();
        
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
function logToTerminal(message, type = 'info') {
    const content = document.getElementById('terminal-content');
    if (!content) return;
    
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


// ==================== 页面加载 ====================
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        console.log('📱 DOMContentLoaded 触发');
        init();
    });
} else {
    console.log('📱 DOM 已就绪，立即初始化');
    init();
}

setTimeout(() => {
    if (projects.length === 0) {
        console.log('🔄 延迟初始化检查...');
        init();
    }
}, 500);
