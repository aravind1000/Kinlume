"use client";

import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  BrainCircuit,
  Check,
  ChevronDown,
  Globe2,
  HandHeart,
  ImagePlus,
  Languages,
  LoaderCircle,
  LockKeyhole,
  MapPin,
  MessageCircle,
  Rocket,
  ShieldCheck,
  Sparkles,
  Target,
  UserRound,
  Wrench
} from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Button, Tag } from "./ui";
import styles from "./onboarding-flow.module.css";

export type OnboardingData = {
  firstName: string;
  lastName: string;
  ageRange: string;
  location: string;
  timezone: string;
  languages: string;
  currentGoals: string;
  yearlyGoals: string;
  ambitions: string;
  projects: string;
  skills: string;
  softSkills: string;
  domainKnowledge: string;
  experience: string;
  offers: string;
  needs: string;
  interests: string;
  relationshipTypes: string[];
  communication: string[];
  anonymousIntroductions: boolean;
  privacy: "PRIVATE" | "MATCHING_ONLY" | "CONNECTIONS_ONLY" | "PUBLIC";
};

type RelationshipType = "FRIENDSHIP" | "MENTORSHIP" | "ENTREPRENEURSHIP" | "JOB" | "COLLABORATION" | "LEARNING" | "LOCAL_ACTIVITY" | "TRAVEL" | "NETWORKING";
type CommunicationMode = "TEXT" | "AUDIO" | "VIDEO" | "ONLINE" | "IN_PERSON";
type ValidationFailure = { message: string; step: number };

const limits = {
  firstName: 60,
  lastName: 60,
  city: 100,
  timezone: 80,
  languageName: 50,
  languages: 20,
  graphName: 120,
  goals: 20,
  skills: 30,
  interests: 30,
  needs: 20,
  offers: 20,
  currentFocus: 500,
  currentBuilding: 500,
  currentExploring: 500,
  bio: 2_000,
  freeForm: 10_000
} as const;

const initialData: OnboardingData = {
  firstName: "",
  lastName: "",
  ageRange: "",
  location: "",
  timezone: "",
  languages: "",
  currentGoals: "",
  yearlyGoals: "",
  ambitions: "",
  projects: "",
  skills: "",
  softSkills: "",
  domainKnowledge: "",
  experience: "",
  offers: "",
  needs: "",
  interests: "",
  relationshipTypes: ["Collaboration", "Learning"],
  communication: ["Text", "Online"],
  anonymousIntroductions: false,
  privacy: "MATCHING_ONLY"
};

const steps = [
  { label: "You", icon: UserRound },
  { label: "Direction", icon: Target },
  { label: "Capabilities", icon: Wrench },
  { label: "Exchange", icon: HandHeart },
  { label: "Preferences", icon: MessageCircle },
  { label: "Ready", icon: Sparkles }
];

const relationshipOptions = ["Friendship", "Mentorship", "Entrepreneurship", "Jobs", "Collaboration", "Learning", "Local activities", "Travel", "Networking"];
const communicationOptions = ["Text", "Audio", "Video", "Online", "In person"];

const relationshipTypeMap: Readonly<Partial<Record<string, RelationshipType>>> = {
  Friendship: "FRIENDSHIP", Mentorship: "MENTORSHIP", Entrepreneurship: "ENTREPRENEURSHIP", Jobs: "JOB",
  Collaboration: "COLLABORATION", Learning: "LEARNING", "Local activities": "LOCAL_ACTIVITY", Travel: "TRAVEL", Networking: "NETWORKING"
};

const communicationModeMap: Readonly<Partial<Record<string, CommunicationMode>>> = {
  Text: "TEXT", Audio: "AUDIO", Video: "VIDEO", Online: "ONLINE", "In person": "IN_PERSON"
};

function parsedItems(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function structuredItems(value: string, visibility: OnboardingData["privacy"], maximum: number) {
  const unique = new Map(parsedItems(value).map((name) => [name.normalize("NFKC").toLocaleLowerCase("en-US"), name]));
  return [...unique.values()]
    .slice(0, maximum)
    .map((name) => ({ name: name.slice(0, limits.graphName), ...(name.length > limits.graphName ? { description: name } : {}), visibility }));
}

function freeFormFrom(data: OnboardingData): string {
  return [data.currentGoals, data.yearlyGoals, data.ambitions, data.projects, data.skills, data.softSkills, data.domainKnowledge, data.experience, data.offers, data.needs, data.interests]
    .map((value) => value.trim())
    .filter(Boolean)
    .join("\n");
}

function graphFailure(value: string, label: string, maximum: number, step: number): ValidationFailure | null {
  const items = parsedItems(value);
  if (items.length > maximum) return { step, message: `${label} supports up to ${maximum} entries. Combine similar ideas or remove extras.` };
  if (items.some((item) => item.length > 500)) return { step, message: `Keep each ${label.toLowerCase()} entry to 500 characters or fewer. Separate entries with commas or new lines.` };
  return null;
}

function validateStep(data: OnboardingData, step: number): ValidationFailure | null {
  if (step === 0) {
    if (!data.firstName.trim() || !data.lastName.trim() || !data.location.trim()) return { step, message: "Add your name and approximate location so Kinlume can personalize your profile." };
    if (data.firstName.trim().length > limits.firstName) return { step, message: `First name must be ${limits.firstName} characters or fewer.` };
    if (data.lastName.trim().length > limits.lastName) return { step, message: `Last name must be ${limits.lastName} characters or fewer.` };
    if (data.location.trim().length > limits.city) return { step, message: `City or region must be ${limits.city} characters or fewer.` };
    if (data.timezone.trim().length > limits.timezone) return { step, message: `Timezone must be ${limits.timezone} characters or fewer.` };
    const languages = parsedItems(data.languages);
    if (languages.length > limits.languages) return { step, message: `Add no more than ${limits.languages} languages.` };
    if (languages.some((language) => language.length > limits.languageName)) return { step, message: `Each language must be ${limits.languageName} characters or fewer.` };
  }
  if (step === 1) {
    if (!data.currentGoals.trim()) return { step, message: "Share at least one current goal. It is the strongest signal for who you should meet." };
    return graphFailure([data.currentGoals, data.yearlyGoals, data.ambitions].filter(Boolean).join("\n"), "Goals", limits.goals, step);
  }
  if (step === 2) {
    if (!data.skills.trim()) return { step, message: "Add at least one technical or craft skill so Kinlume can understand what you bring." };
    return graphFailure([data.skills, data.softSkills, data.domainKnowledge].filter(Boolean).join("\n"), "Skills", limits.skills, step);
  }
  if (step === 3) {
    return graphFailure(data.offers, "Offers", limits.offers, step) ?? graphFailure(data.needs, "Needs", limits.needs, step);
  }
  if (step === 4) return graphFailure(data.interests, "Interests", limits.interests, step);
  return null;
}

function validateAll(data: OnboardingData): ValidationFailure | null {
  for (let step = 0; step <= 4; step += 1) {
    const failure = validateStep(data, step);
    if (failure) return failure;
  }
  const freeForm = freeFormFrom(data);
  if (freeForm.length > limits.freeForm) return { step: 1, message: `Your combined answers use ${freeForm.length.toLocaleString()} characters. Shorten them to ${limits.freeForm.toLocaleString()} characters before continuing.` };
  return null;
}

function friendlyFieldName(field: string): string {
  const names: Readonly<Record<string, string>> = {
    freeForm: "Combined answers",
    profile: "Profile details",
    goals: "Goals",
    skills: "Skills",
    interests: "Interests",
    needs: "Needs",
    offers: "Offers",
    intents: "Relationship preferences",
    preferences: "Connection preferences",
    fieldPrivacy: "Privacy settings"
  };
  return names[field] ?? field.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase());
}

function validationFeedback(error: NexusApiError): { message: string; step?: number } {
  if (typeof error.details !== "object" || error.details === null) return { message: error.message };
  const details = error.details as Record<string, unknown>;
  const fieldErrors = typeof details.fieldErrors === "object" && details.fieldErrors !== null ? details.fieldErrors as Record<string, unknown> : null;
  if (!fieldErrors) return { message: error.message };
  for (const [field, value] of Object.entries(fieldErrors)) {
    const firstMessage = Array.isArray(value) ? value.find((item): item is string => typeof item === "string") : undefined;
    if (!firstMessage) continue;
    const stepByField: Readonly<Record<string, number>> = { profile: 0, goals: 1, skills: 2, offers: 3, needs: 3, interests: 4, intents: 4, preferences: 4, fieldPrivacy: 4, freeForm: 1 };
    return { message: `${friendlyFieldName(field)}: ${firstMessage}`, step: stepByField[field] };
  }
  const formErrors = Array.isArray(details.formErrors) ? details.formErrors.find((item): item is string => typeof item === "string") : undefined;
  return { message: formErrors ?? error.message };
}

function TextAreaField({
  label,
  hint,
  value,
  onChange,
  placeholder,
  required = false,
  rows = 3,
  maxLength
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  required?: boolean;
  rows?: number;
  maxLength?: number;
}) {
  return (
    <label className="onboarding-field">
      <span>{label}{required ? <b aria-label="required"> *</b> : null}</span>
      {hint ? <small>{hint}</small> : null}
      <textarea value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} rows={rows} required={required} maxLength={maxLength} />
    </label>
  );
}

function ChipPicker({ options, selected, onChange }: { options: string[]; selected: string[]; onChange: (value: string[]) => void }) {
  function toggle(option: string) {
    onChange(selected.includes(option) ? selected.filter((item) => item !== option) : [...selected, option]);
  }
  return <div className="chip-picker">{options.map((option) => <button type="button" key={option} aria-pressed={selected.includes(option)} onClick={() => toggle(option)} className={selected.includes(option) ? "selected" : ""}>{selected.includes(option) ? <Check size={13} aria-hidden="true" /> : null}{option}</button>)}</div>;
}

export function OnboardingFlow({ initial = {} }: { initial?: Partial<OnboardingData> }) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [furthestStep, setFurthestStep] = useState(0);
  const [data, setData] = useState<OnboardingData>(() => ({ ...initialData, ...initial }));
  const [photo, setPhoto] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const submissionLock = useRef(false);
  const uploadedPhoto = useRef<File | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    const heading = cardRef.current?.querySelector("h1");
    heading?.focus();
  }, [step]);

  useEffect(() => {
    if (!dirty) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [dirty]);

  const progress = ((step + 1) / steps.length) * 100;
  const extracted = useMemo(() => {
    const split = (value: string) => value.split(/[,;\n]/).map((item) => item.trim()).filter(Boolean).slice(0, 5);
    return {
      goals: split([data.currentGoals, data.yearlyGoals, data.ambitions].filter(Boolean).join("\n")),
      skills: split([data.skills, data.softSkills, data.domainKnowledge].filter(Boolean).join("\n")),
      needs: split(data.needs),
      offers: split(data.offers),
      interests: split(data.interests)
    };
  }, [data]);

  function update<K extends keyof OnboardingData>(key: K, value: OnboardingData[K]) {
    if (submissionLock.current) return;
    setDirty(true);
    setData((current) => ({ ...current, [key]: value }));
  }

  function goToStep(target: number) {
    if (submissionLock.current) return;
    setError("");
    setStep(target);
  }

  function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    if (!selected) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(selected.type) || selected.size < 1 || selected.size > 8 * 1024 * 1024) {
      setError("Choose a JPEG, PNG, or WebP profile photo up to 8 MiB.");
      event.target.value = "";
      return;
    }
    setError("");
    setPhoto(selected);
    setDirty(true);
  }

  function next(event?: FormEvent) {
    event?.preventDefault();
    if (submissionLock.current) return;
    setError("");
    const failure = validateStep(data, step);
    if (failure) { setError(failure.message); return; }
    if (freeFormFrom(data).length > limits.freeForm) {
      setError(`Your combined answers exceed ${limits.freeForm.toLocaleString()} characters. Shorten one or more responses before continuing.`);
      return;
    }
    const nextStep = Math.min(steps.length - 1, step + 1);
    setFurthestStep((current) => Math.max(current, nextStep));
    setStep(nextStep);
  }

  async function finish() {
    if (submissionLock.current) return;
    const failure = validateAll(data);
    if (failure) {
      setStep(failure.step);
      setError(failure.message);
      return;
    }
    if (photo && (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.type) || photo.size < 1 || photo.size > 8 * 1024 * 1024)) {
      setStep(0);
      setError("Choose a JPEG, PNG, or WebP profile photo up to 8 MiB.");
      return;
    }
    submissionLock.current = true;
    setSubmitting(true);
    setError("");
    const freeForm = freeFormFrom(data);
    const selectedRelationships = data.relationshipTypes.flatMap((name) => {
      const relationshipType = relationshipTypeMap[name];
      return relationshipType ? [{ name, relationshipType }] : [];
    });
    const communicationModes = data.communication.flatMap((name) => {
      const communicationMode = communicationModeMap[name];
      return communicationMode ? [communicationMode] : [];
    });
    const payload = {
      freeForm,
      profile: {
        firstName: data.firstName.trim(),
        lastName: data.lastName.trim(),
        ageRange: data.ageRange || null,
        city: data.location.trim(),
        timezone: data.timezone.trim(),
        languages: parsedItems(data.languages).slice(0, limits.languages),
        currentFocus: data.currentGoals.trim().slice(0, limits.currentFocus) || null,
        currentBuilding: data.projects.trim().slice(0, limits.currentBuilding) || null,
        currentExploring: data.ambitions.trim().slice(0, limits.currentExploring) || null,
        bio: data.experience.trim().slice(0, limits.bio) || null
      },
      goals: structuredItems([data.currentGoals, data.yearlyGoals, data.ambitions].filter(Boolean).join("\n"), data.privacy, limits.goals),
      skills: structuredItems([data.skills, data.softSkills, data.domainKnowledge].filter(Boolean).join("\n"), data.privacy, limits.skills).map((item) => ({ ...item, proficiency: "INTERMEDIATE" })),
      interests: structuredItems(data.interests, data.privacy, limits.interests),
      needs: structuredItems(data.needs, data.privacy, limits.needs),
      offers: structuredItems(data.offers, data.privacy, limits.offers),
      intents: selectedRelationships.map(({ name, relationshipType }) => ({ name: `Open to ${name.toLowerCase()}`, relationshipType, visibility: data.privacy })),
      preferences: {
        relationshipTypes: selectedRelationships.map(({ relationshipType }) => relationshipType),
        communicationModes,
        remoteOkay: data.communication.includes("Online"),
        inPersonOkay: data.communication.includes("In person"),
        messagingPermission: "REQUESTS",
        presenceVisibility: "CONNECTIONS",
        anonymousIntroductions: data.anonymousIntroductions,
        locationVisibility: data.privacy,
        defaultProfileVisibility: data.privacy,
        defaultGoalVisibility: data.privacy,
        defaultNeedVisibility: data.privacy,
        defaultOfferVisibility: data.privacy
      },
      fieldPrivacy: { name: data.privacy, headline: data.privacy, avatarUrl: data.privacy, ageRange: data.privacy, location: data.privacy, languages: data.privacy, currentFocus: data.privacy, currentBuilding: data.privacy, currentLearning: data.privacy, currentExploring: data.privacy, bio: data.privacy }
    };
    try {
      if (!photo && uploadedPhoto.current) {
        // A previous finish attempt may already have saved the selected photo.
        // Removing that selection must also remove our own persisted avatar.
        await apiRequest<unknown>("/api/uploads", { method: "DELETE" });
        uploadedPhoto.current = null;
      }
      if (photo && uploadedPhoto.current !== photo) {
        const form = new FormData();
        form.set("file", photo);
        await apiRequest<unknown>("/api/uploads", { method: "POST", body: form });
        uploadedPhoto.current = photo;
      }
      await apiRequest<unknown>("/api/onboarding", { method: "POST", body: JSON.stringify(payload) });
      setDirty(false);
      router.replace("/home?welcome=true");
      router.refresh();
    } catch (requestError: unknown) {
      if (requestError instanceof NexusApiError) {
        const feedback = validationFeedback(requestError);
        if (feedback.step !== undefined) setStep(feedback.step);
        setError(feedback.message);
      } else {
        setError("We couldn't save your profile. Your answers are still here—please try again.");
      }
      setSubmitting(false);
      submissionLock.current = false;
    }
  }

  const StepIcon = steps[step]?.icon ?? Sparkles;

  return (
    <div className={`onboarding-layout ${styles.layout}`}>
      <nav className="onboarding-aside" aria-label="Profile setup steps">
        <div className="onboarding-progress-copy"><span>Set up your profile</span><strong>Step {step + 1} of {steps.length}</strong></div>
        <div className="onboarding-progress"><progress max={100} value={progress} aria-label={`${Math.round(progress)}% profile signal`} /></div>
        <ol>
          {steps.map(({ label, icon: Icon }, index) => (
            <li key={label} className={index === step ? "active" : index < furthestStep ? "complete" : ""}>
              <button type="button" onClick={() => goToStep(index)} disabled={submitting || index > furthestStep} aria-current={index === step ? "step" : undefined} aria-label={`${index + 1}. ${label}${index < furthestStep ? ", edit answers" : ""}`}>
                <span>{index < furthestStep && index !== step ? <Check size={15} /> : <Icon size={16} />}</span>
                <strong>{label}</strong>
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <main className="onboarding-main" id="main-content">
        <div className="onboarding-mobile-progress"><progress max={100} value={progress} aria-label={`${Math.round(progress)}% profile signal`} /></div>
        <div className="onboarding-card" ref={cardRef} aria-busy={submitting}>
          <div className={styles.stepContext}><div className="onboarding-step-icon"><StepIcon size={18} aria-hidden="true" /></div><span>Step {step + 1} of 6 · {steps[step]?.label}</span><span className={styles.saveStatus}>{submitting ? "Saving profile…" : "Saved when you finish"}</span></div>
          <fieldset className={styles.contents} disabled={submitting}>

          {step === 0 ? (
            <form onSubmit={next}>
              <header><h1 tabIndex={-1}>Let&apos;s discover who you should meet.</h1><p>A few details help us find people with shared goals and complementary skills. Required fields are marked *.</p></header>
              <div className="onboarding-fields two-col">
                <label className="onboarding-field"><span>First name <b>*</b></span><input value={data.firstName} onChange={(event) => update("firstName", event.target.value)} autoComplete="given-name" maxLength={limits.firstName} required /></label>
                <label className="onboarding-field"><span>Last name <b>*</b></span><input value={data.lastName} onChange={(event) => update("lastName", event.target.value)} autoComplete="family-name" maxLength={limits.lastName} required /></label>
                <label className="onboarding-field"><span>Age range</span><span className="select-wrap"><select value={data.ageRange} onChange={(event) => update("ageRange", event.target.value)}><option value="">Prefer not to say</option><option value="AGE_18_24">18–24</option><option value="AGE_25_34">25–34</option><option value="AGE_35_44">35–44</option><option value="AGE_45_54">45–54</option><option value="AGE_55_64">55–64</option><option value="AGE_65_PLUS">65+</option></select><ChevronDown size={15} /></span></label>
                <label className="onboarding-field"><span>City or region <b>*</b></span><span className="input-inline-icon"><MapPin size={16} /><input value={data.location} onChange={(event) => update("location", event.target.value)} placeholder="Bengaluru, India" maxLength={limits.city} required /></span><small>Only coarse location is shown.</small></label>
                <label className="onboarding-field"><span>Timezone</span><span className="input-inline-icon"><Globe2 size={16} /><input value={data.timezone} onChange={(event) => update("timezone", event.target.value)} placeholder="Asia/Kolkata" maxLength={limits.timezone} /></span></label>
                <label className="onboarding-field"><span>Languages</span><span className="input-inline-icon"><Languages size={16} /><input value={data.languages} onChange={(event) => update("languages", event.target.value)} placeholder="English, Hindi, Telugu" maxLength={limits.languages * (limits.languageName + 1)} /></span><small>Separate up to {limits.languages} languages with commas.</small></label>
              </div>
              <div className={styles.photoRow}><ImagePlus size={22} aria-hidden="true" /><div><strong>{photo?.name || "Add a profile photo"}</strong><small>Optional · JPEG, PNG or WebP · Up to 8 MiB</small></div><label className={styles.photoButton}>Choose photo<input ref={fileRef} aria-label="Profile photo" type="file" accept="image/jpeg,image/png,image/webp" onChange={choosePhoto} /></label>{photo ? <button type="button" className={styles.textButton} onClick={() => { setPhoto(null); if (fileRef.current) fileRef.current.value = ""; }}>Remove selected photo</button> : null}</div>
              <p className={styles.privacyNote}><ShieldCheck size={15} aria-hidden="true" />Only a city or region. Never your exact address.</p>
            </form>
          ) : null}

          {step === 1 ? (
            <form onSubmit={next}>
              <header><h1 tabIndex={-1}>What is pulling you forward?</h1><p>Start with a current goal. The other details are optional and can be updated later.</p></header>
              <div className="onboarding-fields">
                <TextAreaField label="What are you focused on right now?" hint="The clearest reason for someone to meet you today." value={data.currentGoals} onChange={(value) => update("currentGoals", value)} placeholder="Build a useful AI product and find a design collaborator" required rows={2} maxLength={limits.currentFocus} />
                <TextAreaField label="What would make this year meaningful?" value={data.yearlyGoals} onChange={(value) => update("yearlyGoals", value)} placeholder="Ship a useful product, develop system design skills, meet collaborators" maxLength={2_000} />
                <TextAreaField label="What are you building or exploring?" value={data.projects} onChange={(value) => update("projects", value)} placeholder="Projects, startup ideas, creative work, research, or professional objectives…" maxLength={limits.currentBuilding} />
                <TextAreaField label="What is the longer ambition?" value={data.ambitions} onChange={(value) => update("ambitions", value)} placeholder="The direction you care about even if the path is not clear yet…" maxLength={limits.currentExploring} />
              </div>
            </form>
          ) : null}

          {step === 2 ? (
            <form onSubmit={next}>
              <header><h1 tabIndex={-1}>What do you bring to the room?</h1><p>Add at least one skill. Separate skills with commas or new lines; experience is optional.</p></header>
              <div className="onboarding-fields">
                <TextAreaField label="Technical or craft skills" value={data.skills} onChange={(value) => update("skills", value)} placeholder="TypeScript, product design, user research" required maxLength={3_000} />
                <TextAreaField label="Human skills" value={data.softSkills} onChange={(value) => update("softSkills", value)} placeholder="Mentoring, facilitation, clear writing" maxLength={2_000} />
                <TextAreaField label="Domain knowledge" value={data.domainKnowledge} onChange={(value) => update("domainKnowledge", value)} placeholder="Healthcare, climate, education" maxLength={2_000} />
                <TextAreaField label="Experience in your own words" value={data.experience} onChange={(value) => update("experience", value)} placeholder="A short summary. No need to recreate your CV." rows={2} maxLength={limits.bio} />
              </div>
            </form>
          ) : null}

          {step === 3 ? (
            <form onSubmit={next}>
              <header><h1 tabIndex={-1}>Where could reciprocity happen?</h1><p>Good connections go both ways. Add what you can offer and where you would value help. Both are optional.</p></header>
              <div className="exchange-grid">
                <div className="exchange-panel offer"><span><HandHeart size={18} /> I can help with</span><TextAreaField label="What would you gladly offer?" hint="Expertise, mentoring or collaboration." value={data.offers} onChange={(value) => update("offers", value)} placeholder="Reviewing an API design, mentoring new engineers" rows={3} maxLength={3_000} /></div>
                <div className="exchange-panel need"><span><Rocket size={18} /> I’m looking for</span><TextAreaField label="What would move you forward?" hint="Skills, advice or people you need." value={data.needs} onChange={(value) => update("needs", value)} placeholder="A product designer, startup feedback" rows={3} maxLength={3_000} /></div>
              </div>
              <div className="reciprocity-tip"><Sparkles size={17} /><p><strong>Specific is generous.</strong> “Review one API design” gives the right person a much easier way to say yes than “help with tech.”</p></div>
            </form>
          ) : null}

          {step === 4 ? (
            <form onSubmit={next}>
              <header><h1 tabIndex={-1}>How should connection feel?</h1><p>Choose what works for you. These preferences help matching, but never commit you to a conversation.</p></header>
              <div className="onboarding-fields">
                <TextAreaField label="Interests and curiosity" value={data.interests} onChange={(value) => update("interests", value)} placeholder="Applied AI, architecture, hiking, independent cinema" maxLength={3_000} />
                <fieldset><legend>What kinds of relationships are welcome?</legend><ChipPicker options={relationshipOptions} selected={data.relationshipTypes} onChange={(value) => update("relationshipTypes", value)} /></fieldset>
                <fieldset><legend>How do you prefer to communicate?</legend><ChipPicker options={communicationOptions} selected={data.communication} onChange={(value) => update("communication", value)} /></fieldset>
                <label className={styles.checkboxField}><input type="checkbox" checked={data.anonymousIntroductions} onChange={(event) => update("anonymousIntroductions", event.target.checked)} /><span><strong>Allow anonymous introductions</strong><small>Optional. Your identity is revealed only after both people agree.</small></span></label>
                <label className="onboarding-field"><span>Default field visibility</span><small>You can tune every major field separately from Settings.</small><span className="select-wrap"><select value={data.privacy} onChange={(event) => update("privacy", event.target.value as OnboardingData["privacy"])}><option value="PRIVATE">Private — only me</option><option value="MATCHING_ONLY">Matching only — used privately by Kinlume</option><option value="CONNECTIONS_ONLY">Connections — visible after acceptance</option><option value="PUBLIC">Public — visible in discovery</option></select><ChevronDown size={15} /></span></label>
              </div>
            </form>
          ) : null}

          {step === 5 ? (
            <div>
              <header><h1 tabIndex={-1}>Your Kinlume is ready to take shape.</h1><p>Review your answers before saving. You can change your profile and privacy settings at any time.</p></header>
              <div className={styles.identityReview}><div><strong>{data.firstName} {data.lastName}</strong><span>{data.location}{data.languages ? ` · ${data.languages}` : ""}</span></div><button type="button" className={styles.textButton} onClick={() => goToStep(0)}>Edit identity</button></div>
              <div className="ai-extraction-card">
                <div className="ai-extraction-head"><span><BrainCircuit size={18} /> Your matching context</span><Tag>{data.privacy === "MATCHING_ONLY" ? "Matching only" : data.privacy === "CONNECTIONS_ONLY" ? "Connections only" : data.privacy === "PRIVATE" ? "Private" : "Public"}</Tag></div>
                <div className="extraction-grid">
                  {Object.entries(extracted).map(([key, values]) => (
                    <div key={key}><div className={styles.reviewLabel}><strong>{key}</strong><button type="button" className={styles.textButton} onClick={() => goToStep(key === "goals" ? 1 : key === "skills" ? 2 : key === "interests" ? 4 : 3)} aria-label={`Edit ${key}`}>Edit</button></div><div>{values.length ? values.map((value, index) => <Tag key={`${index}-${value}`}>{value}</Tag>) : <small>Add more context later</small>}</div></div>
                  ))}
                </div>
              </div>
              <div className={styles.reviewPreferences}><LockKeyhole size={16} aria-hidden="true" /><div><strong>You control what others see</strong><p>{data.relationshipTypes.length ? data.relationshipTypes.join(", ") : "No relationship preferences selected"} · {data.communication.length ? data.communication.join(", ") : "No communication preferences selected"}</p><small>Selected visibility applies to your profile fields and matching context.</small></div><button type="button" className={styles.textButton} onClick={() => goToStep(4)}>Edit privacy</button></div>
            </div>
          ) : null}

          </fieldset>
          {error ? <div className="form-notice error" role="alert">{error}</div> : null}
          <footer className="onboarding-actions">
            {step > 0 ? <Button type="button" variant="quiet" disabled={submitting} onClick={() => goToStep(step - 1)}><ArrowLeft size={16} /> Back</Button> : <span className={styles.requiredNote}>* Required</span>}
            {step < steps.length - 1 ? <Button type="button" onClick={() => next()}>Continue <ArrowRight size={16} /></Button> : <Button type="button" onClick={finish} disabled={submitting}>{submitting ? <><LoaderCircle className="spin" size={16} /> Saving your profile…</> : <>Show me who I should meet <ArrowRight size={16} /></>}</Button>}
          </footer>
        </div>
      </main>
    </div>
  );
}
