# Clips N'Cutz Salon CRM

Salon management CRM built for Clips N'Cutz Unisex Salon. The salon uses it to run bookings, staff and daily money records.

Built by [LVD Labs](https://github.com/RaphDasilva) with Claude Code.

## What it does

- **Online booking.** Clients book a service from a public booking page.
- **Three dashboards.** Owner, manager and staff each sign in with a PIN and see their own view.
- **Appointments and walk-ins.** The manager records visits, walk-ins and the services delivered.
- **Client records.** Client history, plus a list of lapsed clients who have not returned.
- **Staff attendance.** Daily attendance, with a scheduled job that marks absences.
- **Staff pay.** Commission, tips, advances, penalties and payouts.
- **Money records.** Expenses, daily reconciliation, reports and charts for the owner.

## Tech stack

- Next.js (App Router) and TypeScript
- Supabase for the database
- Recharts for the owner's charts

## Planned

- Automated WhatsApp reminders and follow-up messages for clients. Not built yet.

## Run it locally

```bash
npm install
cp .env.example .env.local   # then fill in your own keys
npm run dev
```

Open http://localhost:3000 in your browser.

## Contact

Raphael Nnaemeka Okolo, okolonnaemeka2017@gmail.com
