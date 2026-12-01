<script lang="ts">
  import { containsHomePath, containsSecretPattern } from '@archwise/domain';
  import {
    DIFFICULTIES,
    MAX_ANSWER_LENGTH,
    MODES,
    QUESTIONS,
    answer,
    answeredCount,
    ask,
    newInterview,
    nextQuestion,
    rate,
    revealHint,
    review,
    type Difficulty,
    type Dimension,
    type InterviewFacts,
    type InterviewState,
    type Mode,
  } from '@archwise/interviewer';

  /*
   * Offline interview practice (Phase 9a): one focused question at a time, a hint ladder, the
   * user's answers and a review scored from visible evidence. No network and no model.
   */
  let {
    facts,
    interview,
    onInterview,
  }: {
    facts: InterviewFacts;
    interview: InterviewState | undefined;
    onInterview: (next: InterviewState | undefined) => void;
  } = $props();

  const MODE_LABELS: Record<Mode, string> = {
    interviewer: 'Interviewer: one question per topic',
    coach: 'Coach: your weakest topic first',
    reviewer: 'Reviewer: score what you have',
  };

  let mode = $state<Mode>('interviewer');
  let difficulty = $state<Difficulty>('core');
  let draft = $state('');
  let draftError = $state('');
  let showReview = $state(false);

  /** The question on the table: the last one asked and not yet answered. */
  const current = $derived.by(() => {
    if (!interview) return null;
    const id = interview.asked.at(-1);
    if (id === undefined || interview.answers[id] !== undefined) return null;
    const question = QUESTIONS.find((item) => item.id === id);
    if (!question) return null;
    return { question, citation: question.trigger ? question.trigger(facts) : null };
  });
  const upcoming = $derived(interview && !current ? nextQuestion(interview, facts) : null);
  const result = $derived(interview && (showReview || interview.mode === 'reviewer') ? review(interview, facts) : null);
  const answered = $derived(interview ? answeredCount(interview) : 0);
  /** Answers are saved with the Sandbox; together they stay well inside its size budget. */
  const ANSWERS_BUDGET = 48 * 1024;

  function start(): void {
    showReview = false;
    draft = '';
    draftError = '';
    onInterview(newInterview(mode, difficulty));
  }
  function askNext(): void {
    if (!interview || !upcoming) return;
    draft = '';
    draftError = '';
    onInterview(ask(interview, upcoming.question.id));
  }
  function submit(): void {
    if (!interview || !current) return;
    // Answers are saved and exported with the Sandbox: never a credential or a home folder.
    if (containsSecretPattern(draft) || containsHomePath(draft)) {
      draftError = 'This answer looks like it contains a credential or a home folder path, so it was not saved.';
      return;
    }
    const bytes = new TextEncoder().encode(JSON.stringify({ ...interview.answers, next: draft })).length;
    if (bytes > ANSWERS_BUDGET) {
      draftError = 'The interview has no room for a longer answer. Shorten it, or start a new interview.';
      return;
    }
    draftError = '';
    onInterview(answer(interview, current.question.id, draft.trim()));
    draft = '';
  }
  function skip(): void {
    if (!interview || !current) return;
    onInterview(answer(interview, current.question.id, ''));
    draft = '';
  }
</script>

<section class="interview-panel" aria-label="Interview practice">
  <p class="interview-note">Offline: questions, hints and the review come from local rules. Nothing is sent anywhere.</p>
  {#if !interview}
    <div class="interview-controls">
      <label>Mode
        <select bind:value={mode}>
          {#each MODES as option (option)}<option value={option}>{MODE_LABELS[option]}</option>{/each}
        </select>
      </label>
      <label>Difficulty
        <select bind:value={difficulty}>
          {#each DIFFICULTIES as option (option)}<option value={option}>{option}</option>{/each}
        </select>
      </label>
      <button type="button" onclick={start}>Start interview</button>
    </div>
  {:else}
    <p class="interview-status">{MODE_LABELS[interview.mode]} · {interview.difficulty} · {answered} answered</p>
    {#if current}
      {@const shown = interview.hints[current.question.id] ?? 0}
      <article class="interview-question" aria-label="Current question">
        <p class="question-prompt">{current.question.prompt}</p>
        {#if current.citation}<p class="question-citation">Cites: {current.citation}</p>{/if}
        {#if shown > 0}
          <ol class="question-hints" aria-label="Hints">
            {#each current.question.hints.slice(0, shown) as hint, i (i)}<li>{hint}</li>{/each}
          </ol>
        {/if}
        <label>Your answer
          <textarea bind:value={draft} maxlength={MAX_ANSWER_LENGTH} rows="4"></textarea>
        </label>
        {#if draftError}<p role="alert">{draftError}</p>{/if}
        <div class="interview-actions">
          <button type="button" onclick={submit} disabled={draft.trim().length === 0}>Save answer</button>
          {#if shown < 3}
            <button type="button" onclick={() => onInterview(revealHint(interview!, current!.question.id))}>
              {shown === 0 ? 'Hint' : 'Stronger hint'}
            </button>
          {/if}
          <button type="button" onclick={skip}>Skip</button>
        </div>
      </article>
    {:else if upcoming}
      <button type="button" onclick={askNext}>{answered === 0 ? 'First question' : 'Next question'}</button>
    {:else if interview.mode !== 'reviewer'}
      <p>No questions left for this mode and difficulty.</p>
    {/if}
    {#if interview.mode !== 'reviewer' && !showReview}
      <button type="button" onclick={() => (showReview = true)}>Finish and review</button>
    {/if}
    {#if result}
      <table class="interview-review">
        <caption>Review (from your answers and what your work shows)</caption>
        <thead><tr><th scope="col">Topic</th><th scope="col">Score</th><th scope="col">From your work</th><th scope="col">Your rating</th><th scope="col">Evidence</th><th scope="col">Hints</th></tr></thead>
        <tbody>
          {#each result.dimensions as row (row.dimension)}
            <tr>
              <th scope="row">{row.label}</th>
              <td>{row.score} / 3</td>
              <td>{row.evidencePoints} / 3</td>
              <td>
                <select aria-label={`Your rating for ${row.label}`} value={row.rating === null ? '' : String(row.rating)}
                  onchange={(event) => {
                    const value = (event.currentTarget as HTMLSelectElement).value;
                    onInterview(rate(interview!, row.dimension as Dimension, value === '' ? null : Number(value)));
                  }}>
                  <option value="">—</option>
                  {#each [0, 1, 2, 3] as score (score)}<option value={String(score)}>{score}</option>{/each}
                </select>
              </td>
              <td>{row.evidence.length > 0 ? row.evidence.join('; ') : 'None yet'}</td>
              <td>{row.hintsUsed}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      <p><strong>Strengths:</strong> {result.strengths.length > 0 ? result.strengths.join(', ') : 'none yet'}</p>
      <p><strong>Gaps:</strong> {result.gaps.length > 0 ? result.gaps.join(', ') : 'none'}</p>
      <p><strong>Next practice:</strong> {result.nextObjective}</p>
      <p class="interview-note">A score is the higher of your rating and what your work shows; both are listed. Strengths and gaps follow your work only.</p>
    {/if}
    <button type="button" onclick={() => onInterview(undefined)}>Discard interview</button>
  {/if}
</section>
