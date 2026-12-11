"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@usesend/ui/src/button";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@usesend/ui/src/form";
import { Input } from "@usesend/ui/src/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@usesend/ui/src/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@usesend/ui/src/select";
import { toast } from "@usesend/ui/src/toaster";
import { ChevronDown, ChevronRight, Lightbulb, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import * as tldts from "tldts";
import { z } from "zod";
import { LimitReason } from "~/lib/constants/plans";
import { useUpgradeModalStore } from "~/store/upgradeModalStore";
import { api } from "~/trpc/react";

const domainSchema = z.object({
  domain: z.string().trim().min(1, "Domain is required"),
  region: z.string().optional(),
  provider: z.enum(["SES", "RESEND"]),
  resendApiKey: z.string().trim().optional(),
});

const providerOptions = [
  {
    value: "RESEND",
    title: "Resend",
    badge: "Free",
    description:
      "Free — uses your own Resend API key (1 domain per Resend account)",
  },
  {
    value: "SES",
    title: "useSend (SES)",
    badge: "Paid",
    description: "Paid plan — sending through useSend's managed Amazon SES",
  },
] as const;

const domainTip =
  "Use subdomains to separate transactional and marketing email.";

export default function AddDomain() {
  const regionQuery = api.domain.getAvailableRegions.useQuery();
  const limitsQuery = api.limits.get.useQuery({ type: LimitReason.DOMAIN });
  const addDomainMutation = api.domain.createDomain.useMutation();
  const openUpgradeModal = useUpgradeModalStore((s) => s.action.openModal);
  const router = useRouter();
  const utils = api.useUtils();
  const form = useForm<z.infer<typeof domainSchema>>({
    resolver: zodResolver(domainSchema),
    defaultValues: {
      domain: "",
      region: "",
      provider: "RESEND",
      resendApiKey: "",
    },
  });
  const domainName = useWatch({ control: form.control, name: "domain" }).trim();
  const provider = useWatch({ control: form.control, name: "provider" });
  const isResend = provider === "RESEND";
  const regions = regionQuery.data ?? [];
  const singleRegion = regions.length === 1 ? regions[0] : undefined;
  const limit = limitsQuery.data;

  function onDomainAdd(values: z.infer<typeof domainSchema>) {
    if (addDomainMutation.isPending || addDomainMutation.isSuccess) return;

    if (!tldts.getDomain(values.domain)) {
      form.setError(
        "domain",
        { message: "Invalid domain" },
        { shouldFocus: true },
      );
      return;
    }

    if (values.provider === "RESEND") {
      if (!/^re_[A-Za-z0-9_-]{8,}$/.test(values.resendApiKey ?? "")) {
        form.setError(
          "resendApiKey",
          { message: "Enter a valid Resend API key (starts with re_)" },
          { shouldFocus: true },
        );
        return;
      }

      addDomainMutation.mutate(
        {
          name: values.domain,
          provider: "RESEND",
          resendApiKey: values.resendApiKey,
        },
        {
          onSuccess: (domain) => {
            void utils.domain.domains.invalidate();
            router.push(`/domains/${domain.id}`);
          },
          onError: (error) => toast.error(error.message),
        },
      );
      return;
    }

    const region = singleRegion || values.region;
    if (!region || !regions.includes(region)) {
      form.setError(
        "region",
        { message: "Select a region" },
        { shouldFocus: true },
      );
      return;
    }

    addDomainMutation.mutate(
      { name: values.domain, region, provider: "SES" },
      {
        onSuccess: (domain) => {
          void utils.domain.domains.invalidate();
          router.push(`/domains/${domain.id}`);
        },
        onError: (error) => toast.error(error.message),
      },
    );
  }

  const isLoading = regionQuery.isLoading || limitsQuery.isLoading;
  const sesBlockedByLimit = !isResend && !!limit?.isLimitReached;
  const availabilityError = isResend
    ? null
    : regionQuery.isError
    ? "Sending regions couldn't be loaded. Refresh and try again."
    : !isLoading && regions.length === 0
      ? "No sending region is configured. Ask your administrator to configure SES."
      : null;

  return (
    <div className="grid items-start gap-8 min-[1100px]:grid-cols-2 min-[1100px]:gap-12 xl:gap-16">
      <Form {...form}>
        <form
          onSubmit={form.handleSubmit(onDomainAdd)}
          className="min-w-0 space-y-5"
        >
          <FormField
            control={form.control}
            name="provider"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Sending provider</FormLabel>
                <div
                  role="radiogroup"
                  aria-label="Sending provider"
                  className="grid gap-3 sm:grid-cols-2"
                >
                  {providerOptions.map((option) => {
                    const selected = field.value === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => field.onChange(option.value)}
                        className={`rounded-xl border p-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${
                          selected
                            ? "border-foreground bg-muted/60"
                            : "border-border/70 hover:bg-muted/30"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold">
                            {option.title}
                          </span>
                          <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                            {option.badge}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                          {option.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="domain"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <div className="relative">
                  <FormControl>
                    <Input
                      className="h-9 rounded-xl bg-muted/40 pr-10"
                      placeholder="updates.example.com"
                      autoCapitalize="none"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={253}
                      {...field}
                    />
                  </FormControl>
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        aria-label="Domain naming tip"
                        className="absolute inset-y-0 right-0 grid w-9 place-items-center rounded-r-xl text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2"
                      >
                        <Lightbulb className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="end"
                      className="w-56 p-3 text-sm motion-reduce:animate-none"
                    >
                      {domainTip}
                    </PopoverContent>
                  </Popover>
                </div>
                <FormDescription className="sr-only">
                  {domainTip}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          {isResend && (
            <FormField
              control={form.control}
              name="resendApiKey"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Resend API key</FormLabel>
                  <FormControl>
                    <Input
                      type="password"
                      className="h-9 rounded-xl bg-muted/40"
                      placeholder="re_…"
                      autoComplete="off"
                      spellCheck={false}
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    Needs full access. The key is stored encrypted and never
                    shown again.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}

          {!isResend && regions.length > 1 && (
            <FormField
              control={form.control}
              name="region"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Region</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger
                        ref={field.ref}
                        aria-required="true"
                        className="h-9 rounded-xl bg-muted/40"
                      >
                        <SelectValue placeholder="Select a sending region" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {regions.map((region) => (
                        <SelectItem value={region} key={region}>
                          {region}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}

          <details className="group">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-md py-1 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 [&::-webkit-details-marker]:hidden">
              <ChevronRight
                className="h-4 w-4 motion-safe:transition-transform group-open:rotate-90"
                aria-hidden="true"
              />
              Advanced options
            </summary>
            <div className="space-y-3 pb-1 pt-4 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:duration-200">
              {!isResend && singleRegion && (
                <div className="space-y-2">
                  <label
                    htmlFor="domain-region"
                    className="text-sm font-medium"
                  >
                    Region
                  </label>
                  <Input
                    id="domain-region"
                    value={singleRegion}
                    readOnly
                    className="h-9 rounded-xl bg-muted/40"
                  />
                </div>
              )}
              <p className="text-xs leading-relaxed text-muted-foreground">
                You can configure click and open tracking after adding the
                domain.
              </p>
            </div>
          </details>

          {availabilityError && (
            <p role="alert" className="text-sm text-destructive">
              {availabilityError}
            </p>
          )}
          {isLoading && !isResend && (
            <p role="status" className="text-sm text-muted-foreground">
              Checking available sending regions…
            </p>
          )}
          {sesBlockedByLimit && limit && (
            <div className="space-y-3">
              <p role="status" className="text-sm text-muted-foreground">
                Your team has reached its useSend (SES) domain limit. Resend
                domains are not limited.
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => openUpgradeModal(limit.reason)}
              >
                View upgrade options
              </Button>
            </div>
          )}
          <Button
            className="h-8 gap-1 rounded-xl px-3 motion-safe:active:scale-[0.98]"
            type="submit"
            disabled={
              addDomainMutation.isPending ||
              addDomainMutation.isSuccess ||
              (!isResend && isLoading) ||
              sesBlockedByLimit ||
              !!availabilityError
            }
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            {addDomainMutation.isPending ? "Adding domain…" : "Add domain"}
          </Button>
        </form>
      </Form>

      <div
        aria-hidden="true"
        className="min-w-0 rounded-[1.4rem] border border-border/70 bg-gradient-to-br from-muted/25 via-background to-background p-5 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted text-sm text-muted-foreground">
            Y
          </div>
          <div className="min-w-0 text-sm">
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 font-semibold">Your Name</span>
              <span className="flex min-w-0 items-center text-muted-foreground">
                <span className="shrink-0">&lt;youremail@</span>
                {domainName ? (
                  <span
                    className="truncate text-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150"
                    data-domain-preview
                  >
                    {domainName}
                  </span>
                ) : (
                  <span className="h-2.5 w-20 shrink rounded-full bg-muted" />
                )}
                <span className="shrink-0">&gt;</span>
              </span>
            </div>
            <div className="flex items-center gap-1 text-muted-foreground">
              to me <ChevronDown className="h-3 w-3" />
            </div>
          </div>
        </div>
        <div className="mt-4 space-y-3 border-t border-border/70 pb-5 pt-4">
          <div className="h-3 w-3/5 rounded bg-muted" />
          <div className="h-3 w-4/5 rounded bg-muted" />
          <div className="h-3 w-2/3 rounded bg-muted" />
        </div>
      </div>
    </div>
  );
}
