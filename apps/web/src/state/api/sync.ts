import type {
  AuthActionResponse,
  CompleteOAuthBody,
  ConnectGarminPersonalKeyBody,
  DropboxFolderResponse,
  DropboxSyncResponse,
  DropboxSyncStatusResponse,
  GarminLoginResponse,
  OAuthConnectUrlResponse,
  GarminSyncResponse,
  GarminSyncStatusResponse,
  OuraSyncResponse,
  OuraSyncStatusResponse,
  StravaSyncResponse,
  StravaSyncStatusResponse,
  GravlSyncResponse,
  GravlSyncStatusResponse,
  HomeAssistantEntitiesResponse,
  HomeAssistantSyncResponse,
  HomeAssistantSyncStatusResponse,
  SetDropboxFolderBody,
  SyncWeatherBody,
  WahooSyncResponse,
  WahooSyncStatusResponse,
  WeatherSyncResponse,
  WeatherSyncStatusResponse,
  WithingsPushSubscribeResponse,
  WithingsSyncResponse,
  WithingsSyncStatusResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

export const fetchActivityWatchStatus = async (): Promise<{ last_sync_time: string | null }[]> => {
  const { token } = auth.value
  const response = await axios.get<{
    success: boolean
    states?: { last_sync_time: string | null }[]
  }>(`${API_URL}/sync/activitywatch/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data.states ?? []
}

export const getOuraConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<{ success: boolean; url: string }>(`${API_URL}/auth/oura/connect`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data.url
}

export const disconnectOura = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/oura/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncOura = async (fullResync?: boolean): Promise<OuraSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<OuraSyncResponse>(
    `${API_URL}/sync/oura`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchOuraSyncStatus = async (): Promise<OuraSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<OuraSyncStatusResponse>(`${API_URL}/sync/oura/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const connectGarmin = async (email: string, password: string): Promise<GarminLoginResponse> => {
  const { token } = auth.value
  const response = await axios.post<GarminLoginResponse>(
    `${API_URL}/auth/garmin/login`,
    { email, password },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const verifyGarminMfa = async (mfaCode: string): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/garmin/mfa`,
    { mfa_code: mfaCode },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const disconnectGarmin = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/garmin/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const connectGarminPersonalKey = async (
  apiKey: string,
  expiresAt: string,
): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const body: ConnectGarminPersonalKeyBody = { api_key: apiKey, expires_at: expiresAt }
  const response = await axios.post<AuthActionResponse>(`${API_URL}/auth/garmin/personal-key`, body, {
    headers: { Authorization: `Bearer ${token}` },
    validateStatus: () => true,
  })
  return response.data
}

export const disconnectGarminPersonalKey = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/garmin/personal-key/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const getGarminOAuthConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<OAuthConnectUrlResponse>(`${API_URL}/auth/garmin/oauth/connect`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.data.url) throw new Error(response.data.error ?? 'Garmin sign-in is not available')
  return response.data.url
}

export type OAuthProvider = 'dropbox' | 'garmin' | 'gravl' | 'oura' | 'strava' | 'wahoo' | 'withings'

const OAUTH_COMPLETE_PATHS: Record<OAuthProvider, string> = {
  dropbox: '/auth/dropbox/complete',
  garmin: '/auth/garmin/oauth/complete',
  gravl: '/auth/gravl/complete',
  oura: '/auth/oura/complete',
  strava: '/auth/strava/complete',
  withings: '/auth/withings/complete',
  wahoo: '/auth/wahoo/complete',
}

/** Finishes a sign-in the provider's callback handed to the page, as the signed-in user. */
export const completeOAuth = async (
  provider: OAuthProvider,
  code: string,
  state: string,
): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const body: CompleteOAuthBody = { code, state }
  const response = await axios.post<AuthActionResponse>(`${API_URL}${OAUTH_COMPLETE_PATHS[provider]}`, body, {
    headers: { Authorization: `Bearer ${token}` },
    validateStatus: () => true,
  })
  return response.data
}

export const disconnectGarminOAuth = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/garmin/oauth/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncGarmin = async (fullResync?: boolean): Promise<GarminSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<GarminSyncResponse>(
    `${API_URL}/sync/garmin`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchGarminSyncStatus = async (): Promise<GarminSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<GarminSyncStatusResponse>(`${API_URL}/sync/garmin/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const getStravaConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<{ success: boolean; url: string }>(`${API_URL}/auth/strava/connect`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data.url
}

export const disconnectStrava = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/strava/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncStrava = async (fullResync?: boolean): Promise<StravaSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<StravaSyncResponse>(
    `${API_URL}/sync/strava`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchStravaSyncStatus = async (): Promise<StravaSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<StravaSyncStatusResponse>(`${API_URL}/sync/strava/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const getGravlConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<{ success: boolean; url: string }>(`${API_URL}/auth/gravl/connect`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data.url
}

export const disconnectGravl = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/gravl/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncGravl = async (fullResync?: boolean): Promise<GravlSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<GravlSyncResponse>(
    `${API_URL}/sync/gravl`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchGravlSyncStatus = async (): Promise<GravlSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<GravlSyncStatusResponse>(`${API_URL}/sync/gravl/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const getWithingsConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<OAuthConnectUrlResponse>(`${API_URL}/auth/withings/connect`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.data.url) throw new Error(response.data.error ?? 'Withings sign-in is not available')
  return response.data.url
}

export const disconnectWithings = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/withings/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const subscribeWithingsPush = async (): Promise<WithingsPushSubscribeResponse> => {
  const { token } = auth.value
  const response = await axios.post<WithingsPushSubscribeResponse>(
    `${API_URL}/auth/withings/subscribe`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncWithings = async (fullResync?: boolean): Promise<WithingsSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<WithingsSyncResponse>(
    `${API_URL}/sync/withings`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchWithingsSyncStatus = async (): Promise<WithingsSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<WithingsSyncStatusResponse>(`${API_URL}/sync/withings/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const syncHomeAssistant = async (fullResync?: boolean): Promise<HomeAssistantSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<HomeAssistantSyncResponse>(
    `${API_URL}/sync/home-assistant`,
    { full_resync: fullResync },
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchHomeAssistantSyncStatus = async (): Promise<HomeAssistantSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<HomeAssistantSyncStatusResponse>(`${API_URL}/sync/home-assistant/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchHomeAssistantEntities = async (): Promise<HomeAssistantEntitiesResponse> => {
  const { token } = auth.value
  const response = await axios.get<HomeAssistantEntitiesResponse>(`${API_URL}/home-assistant/entities`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const syncWeather = async (body: SyncWeatherBody = {}): Promise<WeatherSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<WeatherSyncResponse>(`${API_URL}/sync/weather`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchWeatherSyncStatus = async (): Promise<WeatherSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<WeatherSyncStatusResponse>(`${API_URL}/sync/weather/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const getDropboxConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<OAuthConnectUrlResponse>(`${API_URL}/auth/dropbox/connect`, {
    headers: { Authorization: `Bearer ${token}` },
    validateStatus: () => true,
  })
  if (!response.data.url) throw new Error(response.data.error ?? 'Dropbox sign-in is not available')
  return response.data.url
}

export const disconnectDropbox = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/dropbox/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncDropbox = async (): Promise<DropboxSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<DropboxSyncResponse>(
    `${API_URL}/sync/dropbox`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchDropboxSyncStatus = async (): Promise<DropboxSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<DropboxSyncStatusResponse>(`${API_URL}/sync/dropbox/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const fetchDropboxFolder = async (): Promise<DropboxFolderResponse> => {
  const { token } = auth.value
  const response = await axios.get<DropboxFolderResponse>(`${API_URL}/dropbox/folder`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const updateDropboxFolder = async (folderPath: string): Promise<DropboxFolderResponse> => {
  const { token } = auth.value
  const body: SetDropboxFolderBody = { folder_path: folderPath }
  const response = await axios.put<DropboxFolderResponse>(`${API_URL}/dropbox/folder`, body, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}

export const getWahooConnectUrl = async (): Promise<string> => {
  const { token } = auth.value
  const response = await axios.get<OAuthConnectUrlResponse>(`${API_URL}/auth/wahoo/connect`, {
    headers: { Authorization: `Bearer ${token}` },
    validateStatus: () => true,
  })
  if (!response.data.url) throw new Error(response.data.error ?? 'Wahoo sign-in is not available')
  return response.data.url
}

export const disconnectWahoo = async (): Promise<AuthActionResponse> => {
  const { token } = auth.value
  const response = await axios.post<AuthActionResponse>(
    `${API_URL}/auth/wahoo/disconnect`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const syncWahoo = async (): Promise<WahooSyncResponse> => {
  const { token } = auth.value
  const response = await axios.post<WahooSyncResponse>(
    `${API_URL}/sync/wahoo`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}

export const fetchWahooSyncStatus = async (): Promise<WahooSyncStatusResponse> => {
  const { token } = auth.value
  const response = await axios.get<WahooSyncStatusResponse>(`${API_URL}/sync/wahoo/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return response.data
}
