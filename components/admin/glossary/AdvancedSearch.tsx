'use client';

import { useState } from 'react';
import { MdHelpOutline } from 'react-icons/md';
import Button from '@/components/Button';
import Chip from '@/components/Chip';
import Collapse from '@/components/Collapse';
import Modal from '@/components/Modal';

const presets = [
  ['原创翻译', '原创'],
  ['敏感标签', '敏感'],
  ['限制级', '限制级'],
  ['已翻译', '已翻译'],
  ['千图以上', 'count.gte:1000'],
  ['名称异常', '名称异常'],
  ['分类异常', '分类异常'],
  ['别名异常', '别名异常'],
] as const;

const examples = [
  ['按译名或别名', 'cn:紫悦 OR alias:暮暮'],
  ['热门未译标签', 'count.gte:1000 AND 未翻译'],
  ['查找角色和画师', '(en:oc:* OR en:artist:*) AND -限制级'],
  ['按译者查找', '译者:"示例小编"'],
] as const;

export default function AdvancedSearch({
  open,
  admin,
  disabled,
  exact,
  search,
  onExact,
  onSearch,
}: {
  open: boolean;
  admin: boolean;
  disabled: boolean;
  exact: boolean;
  search: string;
  onExact: () => void;
  onSearch: (next: string) => void;
}) {
  const [help, setHelp] = useState(false);
  return (
    <>
      <Collapse open={open} id="dictionary-advanced">
        <div className="space-y-2 rounded-lg bg-surface-container-low p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-title-s">组合条件</span>
            <Button variant="text" size="xs" icon={<MdHelpOutline />} onClick={() => setHelp(true)}>
              语法与示例
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Chip variant="filter" selected={exact} disabled={disabled} onClick={onExact}>
              完整匹配
            </Chip>
            {presets
              .filter(([, key]) => admin || key !== '敏感')
              .map(([label, term]) => (
                <Chip
                  key={term}
                  disabled={disabled}
                  onClick={() => onSearch(search.trim() ? '(' + search.trim() + ') AND ' + term : term)}
                >
                  {label}
                </Chip>
              ))}
          </div>
          <p className="text-body-s text-on-surface-variant">
            点选条件追加到搜索框。完整匹配按整条名称或别名查找，通配符除外。
          </p>
        </div>
      </Collapse>
      <Modal isOpen={help} onClose={() => setHelp(false)} title="词库搜索语法" maxWidth="lg">
        <div className="space-y-4 text-body-m text-on-surface-variant">
          <div className="space-y-2">
            <p>用 AND 或逗号组合条件，用 OR 匹配任一条件，用 NOT、- 或 ! 排除。支持括号、&& 和 ||。</p>
            <p>
              字段：en 英文、cn 中文、alias 别名、description 简介、category 分类、translator 或 editor
              译者。也可以使用中文字段名。
            </p>
            <p>
              图片数 count 和编号 id 支持
              .gt、.gte、.lt、.lte。状态可用已翻译、未翻译、原创、敏感、限制级，例如「敏感:false」。
            </p>
            <p>
              名称异常检查大小写、空格和命名空间；分类异常检查未收录分类或前缀不符；别名异常检查重复、空值及与主译名重合的别名。只筛选，不自动更改。
            </p>
            <p>用 * 匹配任意长度，? 匹配单个字符。含逗号或括号的词用双引号包住，用反斜杠转义特殊字符。</p>
          </div>
          <div className="space-y-1">
            <h3 className="text-title-s text-on-surface">点选示例替换当前搜索</h3>
            {examples.map(([label, query]) => (
              <button
                type="button"
                data-ripple
                key={query}
                className="state-layer relative block w-full rounded-md bg-surface-container-high p-3 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
                disabled={disabled}
                onClick={() => {
                  setHelp(false);
                  onSearch(query);
                }}
              >
                <span className="block text-label-m">{label}</span>
                <span className="block font-mono text-body-m text-on-surface wrap-anywhere">{query}</span>
              </button>
            ))}
          </div>
        </div>
      </Modal>
    </>
  );
}
