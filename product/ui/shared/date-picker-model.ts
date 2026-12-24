export const WEEKS = ['一', '二', '三', '四', '五', '六', '日'] as const
export const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'))
export const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'))

export const pad = (n: number) => String(n).padStart(2, '0')

export function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function nowTime(): string {
  const d = new Date()
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function splitDateTime(v: string): { date: string; time: string } {
  if (!v) return { date: '', time: '' }
  const [date = '', rawTime = ''] = v.split('T')
  return { date, time: rawTime.slice(0, 5) }
}

export function parseYm(date: string): [number, number] {
  const m = /^(\d{4})-(\d{2})/.exec(date)
  if (m) return [Number(m[1]), Number(m[2]) - 1]
  const d = new Date()
  return [d.getFullYear(), d.getMonth()]
}

export function buildCalendarDays(year: number, month: number): (string | null)[] {
  const lead = (new Date(year, month, 1).getDay() + 6) % 7
  const total = new Date(year, month + 1, 0).getDate()
  const cells: (string | null)[] = Array(lead).fill(null)
  for (let day = 1; day <= total; day++) {
    cells.push(`${year}-${pad(month + 1)}-${pad(day)}`)
  }
  return cells
}
