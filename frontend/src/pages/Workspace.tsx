import { useState } from 'react';
import type { Role } from '@multi-agent-ops/shared';
import { Notice, PageTitle, PendingButton } from '../components.js';
import { AccountRegistration } from './AccountRegistration.js';
import { BrowserSessionSettings } from './BrowserSession.js';
import { ConfigSettings } from './ConfigSettings.js';

const langfuseTracesUrl = import.meta.env.LANGFUSE_TRACES_URL as string | null;

export function Evaluations() {
  return (
    <>
      <PageTitle
        eyebrow="EVALUATION LAB"
        title="用对照，检验每一次改进"
        description="冻结数据集与配置，保留失败样本、质量、耗时、成本和结论限制。"
      />
      <Notice>离线实验不具备真实发布能力，实验成功不计为真实发布。</Notice>
      <section className="panel">
        <div className="panel-heading">
          <h2>单 Agent / 多 Agent 基线对照</h2>
          <span className="pill">示例 · 尚未运行</span>
        </div>
        <div className="metric-grid compact">
          {[
            ['固定样本', '20'],
            ['数据集', 'V1'],
            ['配置', 'V4'],
            ['真实发布', '0'],
          ].map(([label, value]) => (
            <div className="metric" key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <div className="detail-panel">
          <p className="muted">
            质量、耗时、成本和失败样本：运行完成后展示；结论允许“无明显优势”。
          </p>
          <div className="button-row">
            <PendingButton>运行已配置实验</PendingButton>
            {langfuseTracesUrl ? (
              <a className="button" href={langfuseTracesUrl} target="_blank" rel="noreferrer">
                查看 Langfuse 项目轨迹 ↗
              </a>
            ) : (
              <button disabled>Langfuse 项目未配置</button>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

export function Settings({ role }: { role: Role }) {
  const [tab, setTab] = useState('members');
  return (
    <>
      <PageTitle
        eyebrow="TEAM SETTINGS"
        title="清晰的权限，稳定的约定"
        description="成员、账号授权与基础规则由管理员维护。配置变更创建新版本，执行保留原配置快照。"
      />
      {role !== 'admin' ? (
        <>
          <Notice tone="warning">
            当前为运营人员：可以操作已登记账号的发布浏览器；成员管理、账号登记及配置变更仅管理员可用。
          </Notice>
          <BrowserSessionSettings />
        </>
      ) : (
        <section className="panel">
          <div className="tab-row panel-tabs">
            {[
              ['members', '团队成员'],
              ['account', '目标账号与授权'],
              ['rules', '基础规则与版本'],
            ].map(([value, label]) => (
              <button
                className={tab === value ? 'selected' : ''}
                key={value}
                onClick={() => setTab(value!)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="detail-panel">
            {tab === 'members' ? (
              <>
                <h2>团队成员</h2>
                <p>管理员 · 成员与配置管理</p>
                <p>运营人员 · 业务操作与评测</p>
                <PendingButton>修改成员权限</PendingButton>
                <p className="muted">最后一名有效管理员不可禁用或降级。</p>
              </>
            ) : tab === 'account' ? (
              <>
                <AccountRegistration />
                <h2>官方API授权</h2>
                <Notice tone="warning">官方发布授权未配置；不能发起官方 API 发布。</Notice>
                <PendingButton>前往官方授权</PendingButton>
                <p className="muted">仅展示授权状态与验证结果，凭据不在页面明文展示。</p>
              </>
            ) : (
              <>
                <div className="panel-heading">
                  <h2>文案规则</h2>
                </div>
                <ConfigSettings />
              </>
            )}
          </div>
        </section>
      )}
    </>
  );
}
