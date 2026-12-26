export const PROVIDERS = {
  NAGOYA_CITY_BUS: 'nagoya_city_bus',
  YOKOHAMA_CITY_BUS: 'yokohama_city_bus',
  SOTETSU_BUS: 'sotetsu_bus',
} as const

export type ProviderId = (typeof PROVIDERS)[keyof typeof PROVIDERS]

export interface ProviderConfig {
  id: string
  displayName: string
  /**
   * 祝日のダイヤを calendar_dates（日付ごとの例外）で表しているか。GTFS の事業者は true。
   * false の事業者は例外を持たないので、平日・土曜の祝日を日曜のダイヤで扱う（lib/gtfs/service-resolver）
   */
  holidaysInCalendarDates: boolean
}

export const PROVIDER_CONFIGS: ProviderConfig[] = [
  { id: PROVIDERS.NAGOYA_CITY_BUS, displayName: '名古屋市バス', holidaysInCalendarDates: true },
  { id: PROVIDERS.YOKOHAMA_CITY_BUS, displayName: '横浜市営バス', holidaysInCalendarDates: true },
  { id: PROVIDERS.SOTETSU_BUS, displayName: '相鉄バス', holidaysInCalendarDates: false },
]

export type AreaId = 'nagoya' | 'yokohama'

export interface AreaConfig {
  id: AreaId
  displayName: string
  icon: string
  providerIds: string[]
}

export const AREA_CONFIGS: AreaConfig[] = [
  {
    id: 'nagoya',
    displayName: '名古屋',
    icon: '🏯',
    providerIds: [PROVIDERS.NAGOYA_CITY_BUS],
  },
  {
    id: 'yokohama',
    displayName: '横浜',
    icon: '⚓',
    providerIds: [PROVIDERS.YOKOHAMA_CITY_BUS, PROVIDERS.SOTETSU_BUS],
  },
]

export const DEFAULT_AREA_ID: AreaId = 'nagoya'

export function getAreaConfig(areaId: string): AreaConfig {
  return AREA_CONFIGS.find((a) => a.id === areaId) ?? AREA_CONFIGS[0]
}

export function providerIdToDisplayName(providerId: string): string {
  return PROVIDER_CONFIGS.find((p) => p.id === providerId)?.displayName ?? providerId
}

export function displayNameToProviderId(displayName: string): string | undefined {
  return PROVIDER_CONFIGS.find((p) => p.displayName === displayName)?.id
}
