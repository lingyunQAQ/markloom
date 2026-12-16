import React, { useEffect, useState } from 'react';
import { FilePlus, X } from 'lucide-react';

interface CreateNoteModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (relPath: string, initialContent: string) => Promise<void>;
}

type TemplateKey = 'blank' | 'tech' | 'meeting';

function buildTemplateContent(title: string, tpl: TemplateKey): string {
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  if (tpl === 'tech') {
    return `---
title: ${title}
tags: [技术笔记, 设计]
---

# ${title}

## 背景与目标

- 核心问题：

## 方案设计

\`\`\`typescript
// 示例结构
export function example() {
  return true;
}
\`\`\`

## 待办与后续跟进

- [ ] 补充测试与验证结论
`;
  }

  if (tpl === 'meeting') {
    return `---
title: ${title}
tags: [会议纪要]
---

# ${title}

> 记录日期：${dateStr}

## 核心结论

- 

## 行动项（Action Items）

- [ ] @负责人：
`;
  }

  return `---
title: ${title}
tags: [笔记]
---

# ${title}

`;
}

export const CreateNoteModal: React.FC<CreateNoteModalProps> = ({ open, onClose, onCreate }) => {
  const [folder, setFolder] = useState('');
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<TemplateKey>('blank');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setFolder('');
      setTemplate('blank');
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawName = name.trim() || `未命名笔记-${Date.now().toString().slice(-4)}`;
    const cleanFile = rawName.endsWith('.md') ? rawName : `${rawName}.md`;
    const cleanFolder = folder.trim().replace(/^\/+|\/+$/g, '');
    const relPath = cleanFolder ? `${cleanFolder}/${cleanFile}` : cleanFile;
    const title = cleanFile.replace(/\.md$/i, '');

    setBusy(true);
    try {
      await onCreate(relPath, buildTemplateContent(title, template));
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <h3 style={{ margin: 0, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
            <FilePlus size={18} />
            新建 Markdown 笔记
          </h3>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label>笔记名称（自动补全 .md 后缀）</label>
            <input
              className="form-input"
              autoFocus
              placeholder="例如：同步架构思考 或 项目计划"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label>存放目录（留空则放在知识库根目录）</label>
            <div style={{ display: 'flex', gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
              {[
                { label: '根目录', val: '' },
                { label: '指南', val: '指南' },
                { label: '随笔', val: '随笔' },
                { label: '周报', val: '周报' },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className={`tag-chip ${folder === preset.val ? 'active' : ''}`}
                  onClick={() => setFolder(preset.val)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <input
              className="form-input"
              placeholder="或输入自定义子目录，如 notes/2026"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label>起手模板</label>
            <div className="provider-grid" style={{ marginBottom: 0 }}>
              {[
                { key: 'blank' as const, title: '空白笔记', desc: '仅 Frontmatter 与标题' },
                { key: 'tech' as const, title: '技术方案', desc: '背景 / 代码 / 待办' },
                { key: 'meeting' as const, title: '会议纪要', desc: '结论 / Action Items' },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={`provider-card ${template === t.key ? 'active' : ''}`}
                  onClick={() => setTemplate(t.key)}
                >
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{t.title}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-soft)', marginTop: 2 }}>{t.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? '创建中...' : '创建并打开'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
