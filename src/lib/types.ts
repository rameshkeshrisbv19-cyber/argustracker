export type BBox = { x: number; y: number; w: number; h: number };

export type Mood = "Happy" | "Neutral" | "Stressed" | "Angry" | "Sad" | "Surprised";

export type Posture = "WALKING" | "STANDING" | "RUNNING" | "LOITERING" | "FALLEN";

export type Heading = "NORTH" | "NORTH-EAST" | "EAST" | "SOUTH-EAST" | "SOUTH" | "SOUTH-WEST" | "WEST" | "NORTH-WEST" | "STATIC";

export type Calibration = {
  cameraHeightM: number;
  roadWidthM: number;
  roadSpanFrac: number;
  fovDeg: number;
  tiltDeg: number;
  perspective: boolean;
};

export type FaceInfo = {
  box: BBox;
  confidence: number;
  mood: Mood;
  moodConfidence: number;
  moodVector: Record<Mood, number>;
  yaw: number;
  pitch: number;
  roll: number;
  eyesOpen: number;
};

export type TargetSnapshot = {
  id: string;
  label: string;
  box: BBox;
  confidence: number;
  speedKmh: number;
  heading: Heading;
  posture: Posture;
  activity: string[];
  clothing: { name: string; hex: string };
  ageRange: string;
  gender: string;
  genderConfidence: number;
  dwellMs: number;
  face: FaceInfo | null;
  trail: { x: number; y: number }[];
  distanceM: number;
  threat: number;
};

export type EnvReading = {
  envTime: "DAWN" | "DAY" | "DUSK" | "NIGHT";
  confidence: number;
  lux: number;
  colorTempK: number;
  brightness: number;
  contrast: number;
  shadowIndex: number;
  skyState: "CLEAR" | "CLOUDY" | "OVERCAST" | "NO-SKY";
  roadState: "DRY" | "DAMP" | "WET";
  wetIndex: number;
};

export type LogLine = {
  ts: number;
  text: string;
  tone: "green" | "cyan" | "amber" | "red";
};

export type Alert = {
  id: string;
  level: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  code: string;
  message: string;
  ts: number;
};
