import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  Building2,
  CheckCircle2,
  Clock,
  FolderKanban,
  Percent,
  PieChart,
  Receipt,
  RotateCcw,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { apiFetch, formatCurrency, formatNumber, formatThaiDate, getCachedApiData, isApiCacheFresh, preloadApiGet } from '../lib/api';
import { useRealtimeRefresh } from '../lib/realtime';
import type { DashboardData, DepartmentRecord, PublicSettings, UserRecord } from '../types';
import { SkeletonCards, SkeletonTable, StatusIndicator } from './UiKit';

function buildDashboardUrl(fy: string, dept: string, st: string): string {
  const qs = new URLSearchParams();
  if (fy) qs.set('fiscalYear', fy);
  if (dept) qs.set('departmentId', dept);
  if (st) qs.set('status', st);
  return `/api/dashboard?${qs.toString()}`;
}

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
  onOpenProject: (projectId: string) => void;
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
  const summaryCards = summary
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
    : [];

  const statusColors: Record<string, string> = {
    'ยังไม่เริ่ม': '#64749A',
    'กำลังดำเนินงาน': '#F26B1D',
    'เสร็จสิ้น': '#1E7E62',
    'ระงับ/ชะลอ': '#C83E2B',
  };

  return (
    <div className="space-y-6 animate-content-in">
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

      {/* Filter Bar */}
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
          <label className="block text-xs font-medium text-[#515D7D] mb-1.5">ฝ่ายงาน</label>
          <select
            value={departmentId}
            disabled={user.role === 'head'}
            onChange={(e) => setDepartmentId(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#DFD9C8] bg-[#FAF8F2] text-[#1C2B4F] text-sm focus:bg-white focus:border-[#F26B1D] focus:outline-none disabled:opacity-65"
          >
            <option value="">ทุกฝ่ายงาน</option>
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

        <button
          type="button"
          onClick={handleClearFilters}
          className="btn-pastel btn-secondary px-4 py-2.5 text-sm"
        >
          <RotateCcw className="w-4 h-4 btn-icon" />
          ล้างตัวกรอง
        </button>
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
                    จำนวนโครงการแยกตามฝ่าย
                  </h3>
                  <p className="text-xs text-[#515D7D]">เปรียบเทียบปริมาณงานโครงการแต่ละฝ่าย</p>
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
                                stroke={statusColors[item.status] || '#1C2B4F'}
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
                                style={{ backgroundColor: statusColors[item.status] || '#1C2B4F' }}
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
                    งบประมาณแยกตามฝ่ายงาน
                  </h3>
                  <p className="text-xs text-[#515D7D]">งบได้รับเทียบกับยอดเบิกจ่ายจริงแต่ละฝ่าย</p>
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

            {/* Chart 4: Budget vs Actual per Project */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                    งบประมาณที่ได้รับเทียบกับที่ใช้จริง (รายโครงการ)
                  </h3>
                  <p className="text-xs text-[#515D7D]">เปรียบเทียบ 8 โครงการล่าสุด</p>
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
                <div className="space-y-3">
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
                            {item.name}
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

            {/* Chart 5: Project Progress */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">
                    ความก้าวหน้าโครงการ (%)
                  </h3>
                  <p className="text-xs text-[#515D7D]">ระดับความสำเร็จของโครงการล่าสุด</p>
                </div>
                <div className="w-9 h-9 rounded-xl grad-teal flex items-center justify-center text-white">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
              </div>
              {data.charts.budgetVsActual.length === 0 ? (
                <p className="text-sm text-[#515D7D] py-10 text-center">ยังไม่มีข้อมูลความก้าวหน้า</p>
              ) : (
                <div className="space-y-3">
                  {data.charts.budgetVsActual.map((item) => (
                    <div key={item.projectId} className="space-y-1">
                      <div className="flex justify-between text-xs gap-2">
                        <span className="font-medium text-[#1C2B4F] truncate">{item.name}</span>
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
            {/* Recent Projects */}
            <div className="pastel-card p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-mitr font-medium text-base text-[#1C2B4F]">โครงการล่าสุด</h3>
                <button
                  type="button"
                  onClick={() => onNavigate('projects')}
                  className="text-xs font-medium text-[#F26B1D] hover:underline cursor-pointer"
                >
                  ดูทั้งหมด
                </button>
              </div>
              {data.lists.recentProjects.length === 0 ? (
                <p className="text-sm text-[#515D7D] py-6 text-center">ยังไม่มีโครงการในระบบ</p>
              ) : (
                <div className="divide-y divide-[#DFD9C8]">
                  {data.lists.recentProjects.map((p) => (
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
                        <p className="text-xs text-[#515D7D] mt-0.5 truncate">
                          {p.projectCode} · {p.departmentName} · งบ {formatCurrency(p.budget)} บ.
                        </p>
                      </div>
                      <StatusIndicator status={p.status} />
                    </button>
                  ))}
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
                <div className="divide-y divide-[#DFD9C8]">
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
                <div className="divide-y divide-[#DFD9C8]">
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
            <div className="pastel-card p-6">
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
                <div className="divide-y divide-[#DFD9C8]">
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
  );
}
