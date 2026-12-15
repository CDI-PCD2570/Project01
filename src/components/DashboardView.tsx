import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  Building2,
  CheckCircle2,
  Clock,
  FolderKanban,
  ListChecks,
  Percent,
  PieChart,
  Printer,
  Receipt,
  RotateCcw,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { apiFetch, formatCurrency, formatNumber, formatThaiDate, formatThaiDateTime, getCachedApiData, isApiCacheFresh, preloadApiGet } from '../lib/api';
import { useRealtimeRefresh } from '../lib/realtime';
import type { DashboardData, DepartmentRecord, PublicSettings, UserRecord } from '../types';
import { SkeletonCards, SkeletonTable, StatusIndicator, TransparentLogo } from './UiKit';

function buildDashboardUrl(fy: string, dept: string, st: string): string {
  const qs = new URLSearchParams();
  if (fy) qs.set('fiscalYear', fy);
  if (dept) qs.set('departmentId', dept);
  if (st) qs.set('status', st);
  return `/api/dashboard?${qs.toString()}`;
}

const STATUS_COLORS: Record<string, string> = {
  'ยังไม่เริ่ม': '#64749A',
  'กำลังดำเนินงาน': '#F26B1D',
  'เสร็จสิ้น': '#1E7E62',
  'ระงับ/ชะลอ': '#C83E2B',
};

export function DashboardView({
  user,
  settings,
  departments,
  onOpenProject,
  onNavigate,
  notify,
}: {
  user: UserRecord;
  settings: PublicSettings;
  departments: DepartmentRecord[];
  onOpenProject: (projectId: string, initialTab?: 'info' | 'activities') => void;
  onNavigate: (view: string) => void;
  notify: (type: 'success' | 'error' | 'warning' | 'info', title: string, message?: string) => void;
}) {
  const initialDept = user.role === 'head' ? user.departmentId : '';
  const initialDashUrl = buildDashboardUrl('', initialDept, '');
  const [fiscalYear, setFiscalYear] = useState('');
  const [departmentId, setDepartmentId] = useState(initialDept);
  const [status, setStatus] = useState('');
  const [data, setData] = useState<DashboardData | null>(
    () => getCachedApiData<DashboardData>(initialDashUrl) ?? null
  );
  const [loading, setLoading] = useState(() => !getCachedApiData<DashboardData>(initialDashUrl));
  const [hoveredBar, setHoveredBar] = useState<string | null>(null);

  const handlePrintDashboard = () => {
    try {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print();
        return;
      }
    } catch {
      // Fallback notification when print dialog cannot open directly
    }
    notify('info', 'ไม่สามารถเปิดหน้าต่างพิมพ์อัตโนมัติ', 'กรุณาใช้เมนูแชร์ หรือจุดสามจุดของเบราว์เซอร์ > พิมพ์ เพื่อบันทึกเป็น PDF');
  };

  const loadDashboard = async (fy = fiscalYear, dept = departmentId, st = status, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<DashboardData>(buildDashboardUrl(fy, dept, st));
      if (!res.success || !res.data) {
        if (!silent) notify('error', 'โหลดข้อมูล Dashboard ไม่สำเร็จ', res.message);
        return;
      }
      setData(res.data);
    } catch {
      if (!silent) notify('error', 'เกิดข้อผิดพลาด', 'ไม่สามารถดึงข้อมูลสรุป Dashboard ได้');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    const url = buildDashboardUrl(fiscalYear, departmentId, status);
    const cached = getCachedApiData<DashboardData>(url);
    if (cached) {
      setData(cached);
      setLoading(false);
      if (!isApiCacheFresh(url, 3500)) {
        void loadDashboard(fiscalYear, departmentId, status, true);
      }
    } else {
      void loadDashboard(fiscalYear, departmentId, status, data !== null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiscalYear, departmentId, status]);

  useRealtimeRefresh(() => {
    void loadDashboard(fiscalYear, departmentId, status, true);
  });

  const handleClearFilters = () => {
    setFiscalYear('');
    setDepartmentId(user.role === 'head' ? user.departmentId : '');
    setStatus('');
  };

  const summary = data?.summary;
  const summaryCards = useMemo(
    () =>
      summary
        ? [
            {
              label: 'จำนวนโครงการทั้งหมด',
              value: formatNumber(summary.totalProjects),
              unit: 'โครงการ',
              grad: 'grad-purple',
              Icon: FolderKanban,
              onClick: () => onNavigate('projects'),
            },
            {
              label: 'กำลังดำเนินงาน',
              value: formatNumber(summary.inProgressProjects),
              unit: 'โครงการ',
              grad: 'grad-orange',
              Icon: Clock,
              onClick: () => onNavigate('projects'),
            },
            {
              label: 'ดำเนินงานเสร็จสิ้น',
              value: formatNumber(summary.completedProjects),
              unit: 'โครงการ',
              grad: 'grad-green',
              Icon: CheckCircle2,
              onClick: () => onNavigate('reports'),
            },
            {
              label: 'โครงการล่าช้า / เกินกำหนด',
              value: formatNumber(summary.delayedProjects),
              unit: 'โครงการ',
              grad: 'bg-gradient-to-br from-[#DC2626] to-[#EF4444]',
              Icon: AlertTriangle,
              onClick: () => onNavigate('projects'),
            },
            {
              label: 'งบประมาณทั้งหมด',
              value: formatCurrency(summary.totalBudget),
              unit: 'บาท',
              grad: 'grad-blue',
              Icon: Wallet,
              onClick: () => onNavigate('budgets'),
            },
            {
              label: 'เบิกจ่ายแล้วสะสม',
              value: formatCurrency(summary.totalSpent),
              unit: 'บาท',
              grad: 'grad-teal',
              Icon: Receipt,
              onClick: () => onNavigate('expenses'),
            },
            {
              label: 'งบประมาณคงเหลือ',
              value: formatCurrency(summary.remainingBudget),
              unit: 'บาท',
              grad: 'grad-yellow',
              Icon: Banknote,
              onClick: () => onNavigate('budgets'),
            },
            {
              label: 'ร้อยละการเบิกจ่าย',
              value: `${summary.spentPercent.toFixed(1)}%`,
              unit: 'ของงบทั้งหมด',
              grad: 'grad-purple',
              Icon: Percent,
              onClick: () => onNavigate('budgets'),
            },
          ]
        : [],
    [summary, onNavigate]
  );

  const selectedDepartmentName = useMemo(
    () => departments.find((d) => d.departmentId === departmentId)?.name || 'ทุกกลุ่มงาน',
    [departments, departmentId]
  );

  return (
    <div className="space-y-6 animate-content-in">
      <div className="no-print space-y-6">
      {/* Top School Banner */}
      {settings.bannerUrl && (
        <div className="pastel-card overflow-hidden relative h-44 sm:h-52">
          <img
            src={settings.bannerUrl}
            alt={settings.schoolName}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#1C2B4F]/90 via-[#1C2B4F]/40 to-transparent flex flex-col justify-end p-5 sm:p-7">
            <p className="text-xs text-[#F3F0E6]/90 font-medium">
              {settings.affiliation} · ปีงบประมาณ {fiscalYear || settings.defaultFiscalYear}
            </p>
            <h2 className="font-mitr font-semibold text-xl sm:text-2xl text-[#F3F0E6] mt-0.5">
              {settings.schoolName}
            </h2>
          </div>
        </div>
      )}

      {/* Filter Bar + Print A4 Action */}
      <div className="pastel-card p-4 sm:p-5 flex flex-wrap items-end gap-3.5">
        <div className="flex-1 min-w-[160px]">
          <label className="block text-xs font-medium text-[#515D7D] mb-1.5">ปีงบประมาณ</label>
          <select
            value={fiscalYear}
            onChange={(e) => setFiscalYear(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-[#1C2B4F] text-sm focus:bg-white focus:border-[#F26B1D] focus:outline-none"
          >
            <option value="">ทุกปีงบประมาณ</option>
            {settings.fiscalYears.map((fy) => (
              <option key={fy} value={fy}>
                ปีงบประมาณ {fy}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-1 min-w-[180px]">
          <label className="block text-xs font-medium text-[#515D7D] mb-1.5">กลุ่มงาน</label>
          <select
            value={departmentId}
            disabled={user.role === 'head'}
            onChange={(e) => setDepartmentId(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-[#1C2B4F] text-sm focus:bg-white focus:border-[#F26B1D] focus:outline-none disabled:opacity-65"
          >
            <option value="">ทุกกลุ่มงาน</option>
            {departments.map((d) => (
              <option key={d.departmentId} value={d.departmentId}>
                {d.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-1 min-w-[160px]">
          <label className="block text-xs font-medium text-[#515D7D] mb-1.5">สถานะโครงการ</label>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-[#1C2B4F] text-sm focus:bg-white focus:border-[#F26B1D] focus:outline-none"
          >
            <option value="">ทุกสถานะ</option>
            {settings.projectStatuses.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <button
            type="button"
            onClick={handleClearFilters}
            className="btn-pastel btn-secondary min-h-[44px] px-4 py-2.5 text-sm flex-1 sm:flex-none"
          >
            <RotateCcw className="w-4 h-4 btn-icon" />
            ล้างตัวกรอง
          </button>
          <button
            type="button"
            disabled={loading || !data}
            onClick={handlePrintDashboard}
            className="btn-pastel btn-danger min-h-[44px] px-4 py-2.5 text-sm flex-1 sm:flex-none"
          >
            <Printer className="w-4 h-4 btn-icon" />
            พิมพ์รายงาน A4
          </button>
        </div>
      </div>

      {/* 8 Summary Gradient Cards */}
      {loading || !data ? (
        <>
          <SkeletonCards count={8} />
          <SkeletonTable rows={4} />
        </>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5">
            {summaryCards.map((card, i) => {
              const Icon = card.Icon;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={card.onClick}
                  className={`text-left rounded-[22px] p-5 text-white shadow-[0_12px_30px_-8px_rgba(38,38,38,0.14)] pastel-card-interactive border-0 ${card.grad} relative overflow-hidden`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="card-icon-box w-12 h-12 rounded-2xl bg-white/22 backdrop-blur-xs flex items-center justify-center shrink-0">
                      <Icon className="w-6 h-6 text-white" />
                    </div>
                    <ArrowRight className="card-arrow w-4 h-4 text-white/80 mt-1" />
                  </div>
                  <div className="mt-4">
                    <p className="font-mitr font-semibold text-2xl sm:text-[26px] leading-tight tabular-nums truncate">
                      {card.value}
                    </p>
                    <p className="text-xs text-white/90 mt-1 font-medium">
                      {card.label} · {card.unit}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* 6 Charts Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Chart 1: Projects by Department */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                    จำนวนโครงการแยกตามกลุ่มงาน
                  </h3>
                  <p className="text-xs text-[#515D7D]">เปรียบเทียบปริมาณงานโครงการแต่ละกลุ่มงาน</p>
                </div>
                <div className="w-9 h-9 rounded-xl grad-purple flex items-center justify-center text-white">
                  <Building2 className="w-4 h-4" />
                </div>
              </div>
              {data.charts.byDepartment.length === 0 ? (
                <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีข้อมูลฝ่ายงาน</p>
              ) : (
                <div className="space-y-3.5">
                  {(() => {
                    const maxCount = Math.max(1, ...data.charts.byDepartment.map((d) => d.count));
                    return data.charts.byDepartment.map((d, idx) => {
                      const pct = Math.round((d.count / maxCount) * 100);
                      const barGrads = ['grad-purple', 'grad-orange', 'grad-blue', 'grad-teal', 'grad-green'];
                      return (
                        <div key={d.departmentId} className="space-y-1.5">
                          <div className="flex justify-between text-xs">
                            <span className="font-medium text-[#1C2B4F] truncate pr-2">{d.name}</span>
                            <span className="font-mitr font-medium text-[#1C2B4F] tabular-nums shrink-0">
                              {d.count} โครงการ
                            </span>
                          </div>
                          <div className="h-3 rounded-full bg-[#F3F0E6] overflow-hidden">
                            <div
                              className={`h-full rounded-full ${barGrads[idx % barGrads.length]} transition-all duration-500`}
                              style={{ width: `${Math.max(d.count > 0 ? 6 : 0, pct)}%` }}
                            />
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              )}
            </div>

            {/* Chart 2: Projects by Status (Donut SVG) */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                    สัดส่วนโครงการแยกตามสถานะ
                  </h3>
                  <p className="text-xs text-[#515D7D]">สถานะการดำเนินงานปัจจุบัน</p>
                </div>
                <div className="w-9 h-9 rounded-xl grad-orange flex items-center justify-center text-white">
                  <PieChart className="w-4 h-4" />
                </div>
              </div>
              {(() => {
                const total = data.charts.byStatus.reduce((s, x) => s + x.count, 0);
                const radius = 56;
                const circumference = 2 * Math.PI * radius;
                let offset = 0;

                return (
                  <div className="flex flex-col sm:flex-row items-center gap-6">
                    <div className="relative w-40 h-40 shrink-0">
                      <svg viewBox="0 0 140 140" className="w-full h-full -rotate-90">
                        <circle cx="70" cy="70" r={radius} fill="none" stroke="#EAE5D7" strokeWidth="18" />
                        {total > 0 &&
                          data.charts.byStatus.map((item) => {
                            const frac = item.count / total;
                            const dash = frac * circumference;
                            const seg = (
                              <circle
                                key={item.status}
                                cx="70"
                                cy="70"
                                r={radius}
                                fill="none"
                                stroke={STATUS_COLORS[item.status] || '#1C2B4F'}
                                strokeWidth="18"
                                strokeDasharray={`${dash} ${circumference - dash}`}
                                strokeDashoffset={-offset}
                                strokeLinecap="butt"
                              />
                            );
                            offset += dash;
                            return seg;
                          })}
                      </svg>
                      <div className="absolute inset-0 flex flex-col items-center justify-center">
                        <span className="font-mitr font-semibold text-2xl text-[#1C2B4F] tabular-nums">
                          {total}
                        </span>
                        <span className="text-[11px] text-[#515D7D]">โครงการ</span>
                      </div>
                    </div>
                    <div className="flex-1 w-full space-y-2.5">
                      {data.charts.byStatus.map((item) => {
                        const pct = total > 0 ? Math.round((item.count / total) * 100) : 0;
                        return (
                          <div key={item.status} className="flex items-center justify-between text-sm">
                            <div className="flex items-center gap-2.5">
                              <span
                                className="w-3 h-3 rounded-sm shrink-0"
                                style={{ backgroundColor: STATUS_COLORS[item.status] || '#1C2B4F' }}
                              />
                              <span className="text-[#1C2B4F]">{item.status}</span>
                            </div>
                            <span className="font-mitr text-xs text-[#515D7D] tabular-nums">
                              {item.count} ({pct}%)
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Chart 3: Budget by Department */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                    งบประมาณแยกตามกลุ่มงาน
                  </h3>
                  <p className="text-xs text-[#515D7D]">งบได้รับเทียบกับยอดเบิกจ่ายจริงแต่ละกลุ่มงาน</p>
                </div>
                <div className="w-9 h-9 rounded-xl grad-green flex items-center justify-center text-white">
                  <Wallet className="w-4 h-4" />
                </div>
              </div>
              <div className="space-y-4">
                {(() => {
                  const maxB = Math.max(1, ...data.charts.byDepartment.map((d) => d.budget));
                  return data.charts.byDepartment.map((d) => {
                    const bPct = Math.round((d.budget / maxB) * 100);
                    const sPct = Math.round((d.spent / maxB) * 100);
                    return (
                      <div key={d.departmentId} className="space-y-1.5">
                        <div className="flex justify-between text-xs gap-2">
                          <span className="font-medium text-[#1C2B4F] truncate">{d.name}</span>
                          <span className="text-[#515D7D] tabular-nums shrink-0">
                            ใช้จริง {formatCurrency(d.spent)} / {formatCurrency(d.budget)} บ.
                          </span>
                        </div>
                        <div className="h-3 rounded-full bg-[#F3F0E6] relative overflow-hidden">
                          <div
                            className="absolute inset-y-0 left-0 rounded-full bg-[#1C2B4F]/20"
                            style={{ width: `${bPct}%` }}
                          />
                          <div
                            className="absolute inset-y-0 left-0 rounded-full grad-orange"
                            style={{ width: `${sPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </div>

            {/* Chart 4: Budget vs Actual per Project (ALL Projects) */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                    งบประมาณที่ได้รับเทียบกับที่ใช้จริง (รายโครงการ)
                  </h3>
                  <p className="text-xs text-[#515D7D] tabular-nums">
                    แสดงทั้งหมด {data.charts.budgetVsActual.length} โครงการ
                  </p>
                </div>
                <div className="w-9 h-9 rounded-xl grad-blue flex items-center justify-center text-white">
                  <TrendingUp className="w-4 h-4" />
                </div>
              </div>
              {data.charts.budgetVsActual.length === 0 ? (
                <p className="text-sm text-[#515D7D] py-10 text-center">
                  ยังไม่มีโครงการในเงื่อนไขที่เลือก
                </p>
              ) : (
                <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
                  {data.charts.budgetVsActual.map((item) => {
                    const ratio = item.budget > 0 ? Math.min(100, Math.round((item.spent / item.budget) * 100)) : 0;
                    return (
                      <div key={item.projectId} className="space-y-1">
                        <div className="flex justify-between text-xs gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenProject(item.projectId)}
                            onMouseEnter={() => preloadApiGet(`/api/projects/${item.projectId}`)}
                            onFocus={() => preloadApiGet(`/api/projects/${item.projectId}`)}
                            className="font-medium text-[#1C2B4F] hover:text-[#F26B1D] truncate text-left cursor-pointer"
                          >
                            {item.projectCode ? `${item.projectCode} · ` : ''}{item.name}
                          </button>
                          <span className="tabular-nums text-[#515D7D] shrink-0">
                            {ratio}% ({formatCurrency(item.spent)} / {formatCurrency(item.budget)})
                          </span>
                        </div>
                        <div className="h-2.5 rounded-full bg-[#F3F0E6] overflow-hidden">
                          <div
                            className="h-full rounded-full grad-blue transition-all duration-500"
                            style={{ width: `${ratio}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Chart 5: Project Progress (ALL Projects) */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                    ความก้าวหน้าโครงการ (%)
                  </h3>
                  <p className="text-xs text-[#515D7D] tabular-nums">
                    ระดับความสำเร็จทั้งหมด {data.charts.budgetVsActual.length} โครงการ
                  </p>
                </div>
                <div className="w-9 h-9 rounded-xl grad-teal flex items-center justify-center text-white">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
              </div>
              {data.charts.budgetVsActual.length === 0 ? (
                <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีข้อมูลความก้าวหน้า</p>
              ) : (
                <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
                  {data.charts.budgetVsActual.map((item) => (
                    <div key={item.projectId} className="space-y-1">
                      <div className="flex justify-between text-xs gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenProject(item.projectId)}
                          className="font-medium text-[#1C2B4F] hover:text-[#F26B1D] truncate text-left cursor-pointer"
                        >
                          {item.name}
                        </button>
                        <span className="font-mitr font-medium text-[#F26B1D] tabular-nums shrink-0">
                          {item.progressPercent}%
                        </span>
                      </div>
                      <div className="h-2.5 rounded-full bg-[#F3F0E6] overflow-hidden">
                        <div
                          className="h-full rounded-full grad-orange transition-all duration-500"
                          style={{ width: `${item.progressPercent}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Chart 6: Monthly Expense Summary */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                    สรุปการเบิกจ่ายรายเดือน (ปีงบประมาณ ต.ค.–ก.ย.)
                  </h3>
                  <p className="text-xs text-[#515D7D]">แนวโน้มการเบิกจ่ายงบประมาณตลอด 12 เดือน</p>
                </div>
                <div className="w-9 h-9 rounded-xl grad-orange flex items-center justify-center text-white">
                  <Receipt className="w-4 h-4" />
                </div>
              </div>
              {(() => {
                const maxM = Math.max(1, ...data.charts.monthlyExpenses.map((m) => m.amount));
                return (
                  <div className="pt-4">
                    <div className="flex items-end justify-between gap-1.5 h-44 px-1">
                      {data.charts.monthlyExpenses.map((m) => {
                        const hPct = Math.round((m.amount / maxM) * 100);
                        const isHovered = hoveredBar === m.month;
                        return (
                          <div
                            key={m.month}
                            onMouseEnter={() => setHoveredBar(m.month)}
                            onMouseLeave={() => setHoveredBar(null)}
                            className="flex-1 flex flex-col items-center justify-end h-full relative"
                          >
                            {isHovered && (
                              <div className="absolute -top-7 bg-[#1C2B4F] text-[#F3F0E6] text-[10px] px-2 py-1 rounded-lg whitespace-nowrap z-10 tabular-nums shadow-md">
                                {formatCurrency(m.amount)} บ.
                              </div>
                            )}
                            <div
                              className="w-full max-w-[26px] rounded-t-lg grad-purple transition-all duration-300"
                              style={{ height: `${Math.max(m.amount > 0 ? 10 : 4, hPct)}%`, opacity: m.amount > 0 ? 1 : 0.25 }}
                            />
                            <span className="text-[11px] text-[#515D7D] mt-2 font-medium">{m.month}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>

          {/* 4 Actionable Lists */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* ALL Projects + Sub-Activities */}
            <div className="pastel-card p-6 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div>
                  <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                    โครงการล่าสุด / โครงการและกิจกรรมทั้งหมด ({data.lists.recentProjects.length} โครงการ)
                  </h3>
                  <p className="text-xs text-[#515D7D]">แสดงรายการโครงการและกิจกรรมย่อยทั้งหมดในเงื่อนไขที่เลือก</p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('projects')}
                  className="text-xs font-medium text-[#F26B1D] hover:underline cursor-pointer"
                >
                  จัดการโครงการทั้งหมด
                </button>
              </div>
              {data.lists.recentProjects.length === 0 ? (
                <p className="text-sm text-[#515D7D] py-6 text-center">ยังไม่มีโครงการในระบบ</p>
              ) : (
                <div className="divide-y divide-[#DFD9C8] max-h-[540px] overflow-y-auto pr-1">
                  {data.lists.recentProjects.map((p) => {
                    const acts = p.activities || [];
                    return (
                      <div key={p.projectId} className="py-3.5 px-2 space-y-2">
                        <button
                          type="button"
                          onClick={() => onOpenProject(p.projectId)}
                          onMouseEnter={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                          onFocus={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                          className="w-full flex flex-wrap items-center justify-between gap-3 hover:bg-[#FAF8F2] p-2 -mx-2 rounded-xl transition-colors text-left cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-sm text-[#1C2B4F]">{p.name}</p>
                            <p className="text-xs text-[#515D7D] mt-0.5 tabular-nums">
                              {p.projectCode} · {p.departmentName} · งบ {formatCurrency(p.budget)} บ. (ใช้จริง {formatCurrency(p.spentAmount)} บ.) · ก้าวหน้า {p.progressPercent}%
                            </p>
                          </div>
                          <StatusIndicator status={p.isDelayed ? 'ล่าช้า' : p.status} />
                        </button>

                        {acts.length > 0 && (
                          <div className="ml-3 sm:ml-5 pl-3 border-l border-[#DFD9C8] space-y-1.5">
                            {acts.map((act) => (
                              <button
                                key={act.activityId}
                                type="button"
                                onClick={() => onOpenProject(p.projectId, 'activities')}
                                className="w-full flex flex-wrap items-center justify-between gap-2 text-left py-1 px-2 rounded-lg hover:bg-[#FAF8F2] transition-colors cursor-pointer text-xs"
                              >
                                <span className="flex items-center gap-1.5 min-w-0 text-[#1C2B4F]">
                                  <ListChecks className="w-3.5 h-3.5 text-[#F26B1D] shrink-0" />
                                  <span className="font-medium truncate">
                                    {act.activityCode ? `${act.activityCode} ` : ''}{act.name}
                                  </span>
                                </span>
                                <span className="text-[11px] text-[#515D7D] tabular-nums shrink-0">
                                  {formatThaiDate(act.startDate)}–{formatThaiDate(act.endDate)} · งบ {formatCurrency(act.budget)} บ. · {act.progressPercent}% · {act.status}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Due Soon Projects */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                  โครงการใกล้ครบกำหนด (ภายใน 14 วัน)
                </h3>
              </div>
              {data.lists.dueSoonProjects.length === 0 ? (
                <p className="text-sm text-[#515D7D] py-6 text-center">ไม่มีโครงการใกล้ครบกำหนด</p>
              ) : (
                <div className="divide-y divide-[#DFD9C8] max-h-[380px] overflow-y-auto pr-1">
                  {data.lists.dueSoonProjects.map((p) => (
                    <button
                      key={p.projectId}
                      type="button"
                      onClick={() => onOpenProject(p.projectId)}
                      onMouseEnter={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                      onFocus={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                      className="w-full py-3 flex items-center justify-between gap-3 hover:bg-[#FAF8F2] px-2 rounded-xl transition-colors text-left cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-sm text-[#1C2B4F] truncate">{p.name}</p>
                        <p className="text-xs text-[#515D7D] mt-0.5 tabular-nums">
                          สิ้นสุด {formatThaiDate(p.endDate)} · ความก้าวหน้า {p.progressPercent}%
                        </p>
                      </div>
                      <span className="text-xs font-medium text-[#F26B1D] shrink-0">เร่งติดตาม</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Delayed Projects */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">โครงการล่าช้า / เลยกำหนด</h3>
              </div>
              {data.lists.delayedProjects.length === 0 ? (
                <p className="text-sm text-[#515D7D] py-6 text-center">ไม่มีโครงการที่ล่าช้า</p>
              ) : (
                <div className="divide-y divide-[#DFD9C8] max-h-[380px] overflow-y-auto pr-1">
                  {data.lists.delayedProjects.map((p) => (
                    <button
                      key={p.projectId}
                      type="button"
                      onClick={() => onOpenProject(p.projectId)}
                      onMouseEnter={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                      onFocus={() => preloadApiGet(`/api/projects/${p.projectId}`)}
                      className="w-full py-3 flex items-center justify-between gap-3 hover:bg-[#FAF8F2] px-2 rounded-xl transition-colors text-left cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-sm text-[#1C2B4F] truncate">{p.name}</p>
                        <p className="text-xs text-[#515D7D] mt-0.5 tabular-nums">
                          ครบกำหนด {formatThaiDate(p.endDate)} · {p.responsibleName}
                        </p>
                      </div>
                      <StatusIndicator status="ล่าช้า" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Recent Expenses */}
            <div className="pastel-card p-6 lg:col-span-2">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">รายการเบิกจ่ายล่าสุด</h3>
                <button
                  type="button"
                  onClick={() => onNavigate('expenses')}
                  className="text-xs font-medium text-[#1C2B4F] hover:text-[#F26B1D] hover:underline cursor-pointer"
                >
                  ดูทั้งหมด
                </button>
              </div>
              {data.lists.recentExpenses.length === 0 ? (
                <p className="text-sm text-[#515D7D] py-6 text-center">ยังไม่มีรายการเบิกจ่าย</p>
              ) : (
                <div className="divide-y divide-[#DFD9C8] max-h-[380px] overflow-y-auto pr-1">
                  {data.lists.recentExpenses.map((e) => (
                    <div key={e.expenseId} className="py-3 flex items-center justify-between gap-3 px-2">
                      <div className="min-w-0">
                        <p className="font-medium text-sm text-[#1C2B4F] truncate">{e.description}</p>
                        <p className="text-xs text-[#515D7D] mt-0.5 truncate">
                          {e.projectName} · {formatThaiDate(e.date)} · {e.category}
                        </p>
                      </div>
                      <span className="font-mitr font-medium text-sm text-[#1C2B4F] tabular-nums shrink-0">
                        {formatCurrency(e.amount)} บ.
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
      </div>

      {/* Official Thai Sarabun A4 Print Sheet for Dashboard Report */}
      {data && summary && (() => {
        const sheetContent = (
          <div className="print-only-sheet font-sarabun text-[12.5px] leading-[1.48] text-[#111]">
            {/* Letterhead */}
            <div className="print-keep-together flex items-start gap-3 border-b-2 border-[#1C2B4F] pb-3 mb-4">
              {settings.logoUrl && (
                <TransparentLogo
                  src={settings.logoUrl}
                  alt={settings.schoolName}
                  className="w-14 h-14 object-contain shrink-0"
                />
              )}
              <div className="flex-1 min-w-0">
                <p className="text-[11px] text-[#444]">{settings.affiliation}</p>
                <h2 className="font-mitr font-semibold text-[16px] text-[#111] leading-snug">
                  {settings.schoolName}
                </h2>
                <p className="text-[11px] text-[#444]">{settings.address}</p>
              </div>
              <div className="text-right text-[11px] tabular-nums shrink-0">
                <p className="font-semibold text-[#111]">รายงานสรุปภาพรวมโครงการ</p>
                <p>ปีงบประมาณ: {fiscalYear || 'ทุกปีงบประมาณ'}</p>
                <p>พิมพ์เมื่อ: {formatThaiDateTime(new Date().toISOString())}</p>
              </div>
            </div>

            <div className="print-keep-together text-center mb-4">
              <h3 className="font-mitr font-semibold text-[15px] text-[#111]">
                รายงานผลการดำเนินงานและงบประมาณโครงการ (Dashboard)
              </h3>
              <p className="text-[11.5px] text-[#333] mt-0.5">
                กลุ่มงาน: {selectedDepartmentName} · สถานะ: {status || 'ทุกสถานะ'}
              </p>
            </div>

            {/* Section 1: Overview Metrics */}
            <div className="mb-4 print-keep-together">
              <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                1. สรุปภาพรวมโครงการและงบประมาณ
              </h4>
              <table className="w-full print-table-fixed border-collapse border border-[#777] text-[12px] tabular-nums">
                <tbody>
                  <tr>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold w-1/4">โครงการทั้งหมด</td>
                    <td className="border border-[#777] px-2.5 py-1.5 w-1/4">{formatNumber(summary.totalProjects)} โครงการ</td>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold w-1/4">งบประมาณได้รับรวม</td>
                    <td className="border border-[#777] px-2.5 py-1.5 w-1/4 text-right font-semibold">{formatCurrency(summary.totalBudget)} บาท</td>
                  </tr>
                  <tr>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">กำลังดำเนินงาน</td>
                    <td className="border border-[#777] px-2.5 py-1.5">{formatNumber(summary.inProgressProjects)} โครงการ</td>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">เบิกจ่ายแล้วสะสม</td>
                    <td className="border border-[#777] px-2.5 py-1.5 text-right">{formatCurrency(summary.totalSpent)} บาท ({summary.spentPercent.toFixed(1)}%)</td>
                  </tr>
                  <tr>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">ดำเนินงานเสร็จสิ้น</td>
                    <td className="border border-[#777] px-2.5 py-1.5">{formatNumber(summary.completedProjects)} โครงการ</td>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">งบประมาณคงเหลือ</td>
                    <td className="border border-[#777] px-2.5 py-1.5 text-right">{formatCurrency(summary.remainingBudget)} บาท</td>
                  </tr>
                  <tr>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">โครงการล่าช้า/เลยกำหนด</td>
                    <td className="border border-[#777] px-2.5 py-1.5">{formatNumber(summary.delayedProjects)} โครงการ</td>
                    <td className="border border-[#777] bg-[#F6F6F4] px-2.5 py-1.5 font-semibold">ความก้าวหน้าเฉลี่ย</td>
                    <td className="border border-[#777] px-2.5 py-1.5 text-right">
                      {data.charts.budgetVsActual.length > 0
                        ? `${Math.round(data.charts.budgetVsActual.reduce((s, x) => s + Number(x.progressPercent || 0), 0) / data.charts.budgetVsActual.length)}%`
                        : '0%'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Section 2: By Department */}
            {data.charts.byDepartment.length > 0 && (
              <div className="mb-4">
                <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                  2. สรุปโครงการและงบประมาณแยกตามกลุ่มงาน
                </h4>
                <table className="w-full border-collapse border border-[#777] text-[11.5px] tabular-nums">
                  <thead>
                    <tr className="bg-[#EFEFEA]">
                      <th className="border border-[#777] text-left">กลุ่มงาน / ฝ่ายงาน</th>
                      <th className="border border-[#777] text-center print-nowrap">โครงการ</th>
                      <th className="border border-[#777] text-right print-nowrap">งบได้รับ (บาท)</th>
                      <th className="border border-[#777] text-right print-nowrap">เบิกจ่ายจริง (บาท)</th>
                      <th className="border border-[#777] text-right print-nowrap">ร้อยละเบิกจ่าย</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.charts.byDepartment.map((d) => {
                      const pct = d.budget > 0 ? ((d.spent / d.budget) * 100).toFixed(1) : '0.0';
                      return (
                        <tr key={d.departmentId}>
                          <td className="border border-[#777]">{d.name}</td>
                          <td className="border border-[#777] text-center print-nowrap">{formatNumber(d.count)}</td>
                          <td className="border border-[#777] text-right print-nowrap">{formatCurrency(d.budget)}</td>
                          <td className="border border-[#777] text-right print-nowrap">{formatCurrency(d.spent)}</td>
                          <td className="border border-[#777] text-right print-nowrap">{pct}%</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Section 3: Budget vs Actual per Project (ALL) */}
            <div className="mb-4">
              <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                3. งบประมาณที่ได้รับเทียบกับที่ใช้จริง (รายโครงการทั้งหมด {data.charts.budgetVsActual.length} โครงการ)
              </h4>
              {data.charts.budgetVsActual.length === 0 ? (
                <p className="text-[11.5px] text-[#444]">- ไม่มีโครงการในเงื่อนไขที่เลือก -</p>
              ) : (
                <table className="w-full print-table-compact border-collapse border border-[#777] tabular-nums">
                  <thead>
                    <tr className="bg-[#EFEFEA]">
                      <th className="border border-[#777] text-center print-nowrap">ที่</th>
                      <th className="border border-[#777] text-left">รหัส / ชื่อโครงการ</th>
                      <th className="border border-[#777] text-right print-nowrap">งบได้รับ</th>
                      <th className="border border-[#777] text-right print-nowrap">ใช้จริง</th>
                      <th className="border border-[#777] text-right print-nowrap">คงเหลือ</th>
                      <th className="border border-[#777] text-center print-nowrap">เบิกจ่าย</th>
                      <th className="border border-[#777] text-center print-nowrap">ก้าวหน้า</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.charts.budgetVsActual.map((item, idx) => {
                      const spentPct = item.budget > 0 ? Math.round((item.spent / item.budget) * 100) : 0;
                      const remain = Math.max(0, Number(item.budget || 0) - Number(item.spent || 0));
                      return (
                        <tr key={item.projectId}>
                          <td className="border border-[#777] text-center print-nowrap">{idx + 1}</td>
                          <td className="border border-[#777]">
                            {item.projectCode ? `${item.projectCode} · ` : ''}{item.name}
                            {item.departmentName ? ` (${item.departmentName})` : ''}
                          </td>
                          <td className="border border-[#777] text-right print-nowrap">{formatCurrency(item.budget)}</td>
                          <td className="border border-[#777] text-right print-nowrap">{formatCurrency(item.spent)}</td>
                          <td className="border border-[#777] text-right print-nowrap">{formatCurrency(remain)}</td>
                          <td className="border border-[#777] text-center print-nowrap">{spentPct}%</td>
                          <td className="border border-[#777] text-center print-nowrap">{item.progressPercent}%</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Section 4: ALL Projects & Sub-Activities */}
            <div className="mb-5">
              <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                4. รายการโครงการและกิจกรรมย่อยทั้งหมด ({data.lists.recentProjects.length} โครงการ)
              </h4>
              {data.lists.recentProjects.length === 0 ? (
                <p className="text-[11.5px] text-[#444]">- ไม่มีโครงการในเงื่อนไขที่เลือก -</p>
              ) : (
                <table className="w-full print-table-compact border-collapse border border-[#777] tabular-nums">
                  <thead>
                    <tr className="bg-[#EFEFEA]">
                      <th className="border border-[#777] text-left">โครงการ / กิจกรรมย่อย</th>
                      <th className="border border-[#777] text-center print-nowrap">ระยะเวลา</th>
                      <th className="border border-[#777] text-right print-nowrap">งบประมาณ</th>
                      <th className="border border-[#777] text-center print-nowrap">ก้าวหน้า</th>
                      <th className="border border-[#777] text-center print-nowrap">สถานะ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.lists.recentProjects.map((p, idx) => {
                      const acts = p.activities || [];
                      return (
                        <React.Fragment key={p.projectId}>
                          <tr className="bg-[#F8F8F6]">
                            <td className="border border-[#777] font-semibold">
                              {idx + 1}. {p.projectCode} {p.name}
                              <span className="font-normal text-[#444]"> · {p.departmentName}</span>
                            </td>
                            <td className="border border-[#777] text-center">
                              <span className="block print-nowrap">{formatThaiDate(p.startDate)}</span>
                              <span className="block text-[7.5pt] text-[#444] print-nowrap">– {formatThaiDate(p.endDate)}</span>
                            </td>
                            <td className="border border-[#777] text-right font-semibold print-nowrap">
                              {formatCurrency(p.budget)}
                            </td>
                            <td className="border border-[#777] text-center font-semibold print-nowrap">
                              {p.progressPercent}%
                            </td>
                            <td className="border border-[#777] text-center print-nowrap">
                              {p.isDelayed ? 'ล่าช้า' : p.status}
                            </td>
                          </tr>
                          {acts.map((act) => (
                            <tr key={act.activityId}>
                              <td className="border border-[#777] pl-4 text-[#222]">
                                - {act.activityCode ? `${act.activityCode} ` : ''}{act.name}
                              </td>
                              <td className="border border-[#777] text-center text-[#333]">
                                <span className="block print-nowrap">{formatThaiDate(act.startDate)}</span>
                                <span className="block text-[7.5pt] text-[#444] print-nowrap">– {formatThaiDate(act.endDate)}</span>
                              </td>
                              <td className="border border-[#777] text-right print-nowrap">
                                {formatCurrency(act.budget)}
                              </td>
                              <td className="border border-[#777] text-center print-nowrap">
                                {act.progressPercent}%
                              </td>
                              <td className="border border-[#777] text-center print-nowrap">
                                {act.status}
                              </td>
                            </tr>
                          ))}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Section 5: Monthly Disbursement & Signature Block */}
            <div className="print-keep-together space-y-5">
              <div className="space-y-2">
                <h4 className="print-section-title font-mitr font-semibold text-[13px] text-[#1C2B4F] mb-1.5">
                  5. สรุปการเบิกจ่ายรายเดือน (ปีงบประมาณ ต.ค.–ก.ย.)
                </h4>
                <table className="w-full print-table-fixed print-table-compact border-collapse border border-[#777] tabular-nums">
                  <thead>
                    <tr className="bg-[#EFEFEA]">
                      {data.charts.monthlyExpenses.slice(0, 6).map((m) => (
                        <th key={m.month} className="border border-[#777] text-center print-nowrap">
                          {m.month}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      {data.charts.monthlyExpenses.slice(0, 6).map((m) => (
                        <td key={m.month} className="border border-[#777] text-center print-nowrap">
                          {formatCurrency(m.amount)}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
                <table className="w-full print-table-fixed print-table-compact border-collapse border border-[#777] tabular-nums">
                  <thead>
                    <tr className="bg-[#EFEFEA]">
                      {data.charts.monthlyExpenses.slice(6, 12).map((m) => (
                        <th key={m.month} className="border border-[#777] text-center print-nowrap">
                          {m.month}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      {data.charts.monthlyExpenses.slice(6, 12).map((m) => (
                        <td key={m.month} className="border border-[#777] text-center print-nowrap">
                          {formatCurrency(m.amount)}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end pt-6 text-center text-[12px]">
                <div className="w-64 max-w-full space-y-6">
                  <p>ลงชื่อ ............................................... ผู้รายงาน</p>
                  <div>
                    <p className="whitespace-pre">(                                        )</p>
                    <p className="text-[11px] text-[#444]">{settings.schoolName}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );

        return <div className="hidden print:block">{sheetContent}</div>;
      })()}
    </div>
  );
}
