import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export type WeatherHour = {
  ts: number;
  label: string;
  tempC: number;
  precipProb: number;
  condition: string;
};

export type WeatherPayload = {
  ok: boolean;
  provider: string;
  place: string;
  current: {
    tempC: number;
    feelsLikeC: number;
    humidity: number;
    condition: string;
    windKmh: number;
    pressure: number;
    visibilityKm: number;
    cloudPct: number;
  };
  hourly: WeatherHour[];
  advisory: string;
  rainIn2h: number;
};

const WMO: Record<number, string> = {
  0: "Clear",
  1: "Mostly Clear",
  2: "Partly Cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Rime Fog",
  51: "Light Drizzle",
  53: "Drizzle",
  55: "Heavy Drizzle",
  61: "Light Rain",
  63: "Rain",
  65: "Heavy Rain",
  71: "Light Snow",
  73: "Snow",
  75: "Heavy Snow",
  80: "Rain Showers",
  81: "Rain Showers",
  82: "Violent Showers",
  95: "Thunderstorm",
  96: "Thunder + Hail",
  99: "Severe Thunder",
};

function hourLabel(ts: number) {
  return new Date(ts).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
}

async function fromOpenWeather(lat: number, lon: number, key: string): Promise<WeatherPayload> {
  const [curRes, fcRes] = await Promise.all([
    fetch(
      `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&units=metric&appid=${key}`,
      { cache: "no-store" },
    ),
    fetch(
      `https://api.openweathermap.org/data/2.5/forecast?lat=${lat}&lon=${lon}&units=metric&cnt=8&appid=${key}`,
      { cache: "no-store" },
    ),
  ]);
  if (!curRes.ok) throw new Error(`OWM ${curRes.status}`);
  const cur = (await curRes.json()) as Record<string, never> & Record<string, unknown>;
  const fc = fcRes.ok ? ((await fcRes.json()) as Record<string, unknown>) : { list: [] };

  const c = cur as unknown as {
    name: string;
    main: { temp: number; feels_like: number; humidity: number; pressure: number };
    weather: { main: string; description: string }[];
    wind: { speed: number };
    visibility: number;
    clouds: { all: number };
  };
  const list = ((fc as { list?: unknown[] }).list ?? []) as {
    dt: number;
    main: { temp: number };
    pop?: number;
    weather: { main: string }[];
  }[];

  const hourly: WeatherHour[] = list.slice(0, 6).map((h) => ({
    ts: h.dt * 1000,
    label: hourLabel(h.dt * 1000),
    tempC: Math.round(h.main.temp * 10) / 10,
    precipProb: Math.round((h.pop ?? 0) * 100),
    condition: h.weather?.[0]?.main ?? "—",
  }));

  const rainIn2h = hourly.length ? hourly[0].precipProb : 0;
  return {
    ok: true,
    provider: "OPENWEATHERMAP",
    place: c.name ?? "UNKNOWN SECTOR",
    current: {
      tempC: Math.round(c.main.temp * 10) / 10,
      feelsLikeC: Math.round(c.main.feels_like * 10) / 10,
      humidity: c.main.humidity,
      condition: c.weather?.[0]?.main ?? "—",
      windKmh: Math.round(c.wind.speed * 3.6 * 10) / 10,
      pressure: c.main.pressure,
      visibilityKm: Math.round((c.visibility ?? 10000) / 100) / 10,
      cloudPct: c.clouds?.all ?? 0,
    },
    hourly,
    advisory: advisoryFor(rainIn2h),
    rainIn2h,
  };
}

function advisoryFor(p: number) {
  if (p >= 70) return "HIGH PRECIPITATION RISK — SECURE OPTICS, DEGRADED IR EXPECTED";
  if (p >= 40) return "MODERATE RAIN PROBABILITY — ADVISORY: TRACKING ACCURACY MAY DROP";
  if (p >= 15) return "LOW RAIN PROBABILITY — NOMINAL OPERATIONS";
  return "CLEAR WINDOW — OPTIMAL SURVEILLANCE CONDITIONS";
}

async function fromOpenMeteo(lat: number, lon: number): Promise<WeatherPayload> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,pressure_msl,cloud_cover,visibility` +
    `&hourly=temperature_2m,precipitation_probability,weather_code&forecast_days=2&timezone=auto`;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`open-meteo ${res.status}`);
  const j = (await res.json()) as {
    current: Record<string, number>;
    hourly: {
      time: string[];
      temperature_2m: number[];
      precipitation_probability: number[];
      weather_code: number[];
    };
  };

  const now = Date.now();
  const idx = j.hourly.time.findIndex((t) => new Date(t).getTime() >= now);
  const start = idx < 0 ? 0 : idx;
  const hourly: WeatherHour[] = j.hourly.time.slice(start, start + 6).map((t, i) => {
    const ts = new Date(t).getTime();
    return {
      ts,
      label: hourLabel(ts),
      tempC: j.hourly.temperature_2m[start + i],
      precipProb: j.hourly.precipitation_probability[start + i] ?? 0,
      condition: WMO[j.hourly.weather_code[start + i]] ?? "—",
    };
  });

  const rainIn2h = hourly.length > 1 ? Math.max(hourly[0].precipProb, hourly[1].precipProb) : 0;

  return {
    ok: true,
    provider: "OPEN-METEO/FALLBACK",
    place: `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
    current: {
      tempC: j.current.temperature_2m,
      feelsLikeC: j.current.apparent_temperature,
      humidity: j.current.relative_humidity_2m,
      condition: WMO[j.current.weather_code] ?? "—",
      windKmh: j.current.wind_speed_10m,
      pressure: Math.round(j.current.pressure_msl),
      visibilityKm: Math.round((j.current.visibility ?? 10000) / 100) / 10,
      cloudPct: j.current.cloud_cover,
    },
    hourly,
    advisory: advisoryFor(rainIn2h),
    rainIn2h,
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const lat = Number(searchParams.get("lat"));
  const lon = Number(searchParams.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return NextResponse.json({ ok: false, error: "lat/lon required" }, { status: 400 });
  }

  const key = process.env.OPENWEATHER_API_KEY ?? process.env.OPENWEATHERMAP_API_KEY ?? "";

  if (key && key !== "YOUR_OPENWEATHERMAP_API_KEY") {
    try {
      return NextResponse.json(await fromOpenWeather(lat, lon, key));
    } catch {
      /* fall through to open-meteo */
    }
  }

  try {
    return NextResponse.json(await fromOpenMeteo(lat, lon));
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "weather uplink failed" },
      { status: 502 },
    );
  }
}
