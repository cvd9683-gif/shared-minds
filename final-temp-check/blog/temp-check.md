# Temp Check: how hot are your takes, really?

*Shared Minds · Final project · Cathy Doss*

**[Play it here → temp-check-cathy.vercel.app](https://temp-check-cathy.vercel.app)**

![Temp Check: the first screen](images/01-intro.jpg)

---

## Where this started

I've been watching a lot of **Subway Takes**. If you haven't seen it, Kareem Rahma sits next to someone on the subway, holds out a MetroCard like a microphone, and asks: *"So what's your take?"* The person says something kind of unhinged with total confidence, and then the best part happens. You watch Kareem's face decide whether he's with them or not.

![Subway Takes: "So what's your take?"](images/ref-subway-takes-whats-your-take.png)

What I love about it isn't really the takes. It's the moment right after. Sometimes it's a "100% agree," and you can feel how good it is to be agreed with. Sometimes it's a long pause, and you can feel the person realizing they might be alone on this one.

![Subway Takes: "100% agree."](images/ref-subway-takes-100-agree.png)

That feeling is the whole project. **Am I normal, or am I the only one who thinks this?** Everyone carries around a few opinions they'd think twice about saying out loud, and nobody actually knows how many other people secretly agree.

![Subway Takes logo](images/ref-subway-takes-logo.png)

The second inspiration was **Krillion**, a daily game where you answer 7 prompts and rarer answers sink you deeper into the ocean. I loved that being *different* was the score. Being unusual wasn't wrong, it was deep.

![Krillion: The Daily Dive](images/ref-krillion.jpg)

And the third thing is just a habit. My friends and I send each other our **Brilliant** scores every day. It's a tiny ritual, but it means we have something to talk about. I wanted Temp Check to have that too: same questions for everyone, every day, so you can argue about it after.

---

## What I made

Temp Check is a daily game about opinions. It's anonymous: no accounts, no names.

**Every point on the map is someone's take.** Takes are grouped by what they mean (food near food, dating near dating, New York near New York) and coloured by how many people share them. Takes most people agree with run *room temperature*. Takes almost nobody shares run *scorching*.

![The map: every dot is an anonymous opinion, grouped by topic](images/07-the-map.jpg)

### 01 · Vote

Everyone gets the same 6 takes that day. You agree or disagree, blind, and only *then* do you see how everyone else voted.

![Voting on a take](images/02-vote.jpg)

After each vote, the map travels to where that take lives and draws a line from your last stop. By the end you've drawn a little route through everyone's opinions. Your route.

Each vote gets a reading: what share of people voted the *other* way. If almost everyone disagreed with you, that vote is scorching.

![The reveal after a vote: 96°, almost nobody voted like you](images/03-reveal.jpg)

### 02 · Add yours

This was a big decision: **you have to add your own take before you get your temperature.** It's a little bit of a trade. You've seen everyone else's opinions, now give one back. It also keeps the map growing.

![Adding your own take](images/04-add-yours.jpg)

Your take lands on the map next to the takes it's most similar to in meaning. New takes **start hot**, because right now you're the only one who has said it. As people vote, it either cools off or stays hot.

### 03 · Your temperature

Then you get your score: the average of how alone you were across your 6 votes, plus how you compare to everyone else who played.

![Your temperature card](images/05-your-temperature.jpg)

You can tap any of your votes to fly back to it on the map, and it shows your **loneliest vote** (the one where you had the fewest people on your side). That one is usually the most fun to talk about.

![Where your take landed](images/06-where-you-landed.jpg)

### Share it

Like Wordle or Brilliant, you can send your result to a friend. It looks something like this:

```
Temp Check #2 🌡️ Lukewarm 47°
🟦🟦🟨🟦🟦🟥
Hotter than 92% of the room
temp-check-cathy.vercel.app
```

Each square is one vote, coloured by how alone you were on it. No spoilers, just enough to make someone ask, *"wait, which one was the red one?"*

---

## How it works (the Shared Minds part)

- **Meaning becomes position.** Each take is turned into a list of numbers (an embedding) that captures what it means. Takes with similar meanings get similar numbers, and the map lays them out so similar ideas sit close together. There are no axes; only nearness means anything.
- **Rarity becomes heat.** Before anyone votes, a take's starting temperature comes from how far it sits from its neighbours in meaning. Once 5 people vote, the crowd takes over: temperature = how many people *disagree*.
- **Your take finds its neighbours.** When you add yours, it's placed among the takes closest to it in meaning, so you can see who you're "near" even before anyone votes.
- **The takes cycle.** Every day's 6 are picked once, the same for everyone. Up to 2 of them come from what players wrote on earlier days, once those takes have at least 5 votes. That way nobody is ever the very first person voting, and what you write today could be what everyone argues about next week.
- **One a day.** Like a daily puzzle, you get one Temp Check per day. That makes it feel like a ritual instead of an endless feed.

---

## What changed while I built it

Most of the design came from watching people play and noticing where they got confused:

- **The thermometer was lying (kind of).** At first, the thermometer showed the take's temperature, not *yours*. I was in the minority on a vote and it still said "lukewarm," which felt wrong. So I changed it: the thermometer now shows *your* reading on that vote. That's when it started feeling like a score, and like a game.
- **Nobody wants to be the first voter.** Seeing "1 of 1 agreed" is a dead end. Now the daily set only uses takes that already have real votes.
- **A replay isn't a journey.** I had a "replay your route" moment at the end, and it just wasn't as immersive as I wanted. Moving the travel *into* the voting (the map flies to each take as you vote) made the route feel like something you were making, not something you were watching.
- **Give before you get.** Moving "add your take" before your temperature made the exchange feel fair, and it means more data for the map.
- **People need to talk about it.** That's where the daily number (#1, #2…), the same takes for everyone, and the share text came from.

---

## On a phone

It's built to work on mobile and desktop. On a phone, the map sits on top and the cards come up from the bottom.

![Temp Check on a phone](images/08-phone-intro.jpg)

---

## What's next

- **Real memory.** Right now the live version's storage resets, so the map forgets new takes. Connecting a real database (Firebase) means takes actually stick around and cycle into future days.
- **Real embeddings.** The map currently uses a simpler local stand-in for meaning. Re-baking it with real embeddings should make the neighbourhoods feel even more right.
- **Sound.** I want each temperature to have a sound, so you can *hear* whether you're with the room or alone.

**[Take today's Temp Check →](https://temp-check-cathy.vercel.app)** and send me your score.

---

*References: Subway Takes (Kareem Rahma), Krillion: The Daily Dive, and the Brilliant daily streak that my friends and I won't stop sending each other.*
