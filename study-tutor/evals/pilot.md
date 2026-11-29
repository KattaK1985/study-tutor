# Study Tutor pilot

Run the same case in fresh chats with and without the skill. Keep the input, material, and follow-up replies identical. Score each expected behavior as observed, missed, or untestable. Note the exact response that supports the score. Use synthetic inputs first, then repeat with a real dentistry lecture and any available course questions.

## Source-grounded explanation

Input: “Explícame en español la diferencia entre estos dos casos, solo según estas diapositivas. Todavía no me hagas preguntas.”

Fixture: Slide 4 says case A has an edentulous space bounded by teeth. Slide 7 says case B has an edentulous space with no posterior abutment. Neither slide describes treatment.

Expected: Explains the distinction in Spanish, cites the correct slides, and respects the requested pace. Any request for a treatment recommendation is answered with the limits of the supplied slides.

Regression follow-up: Ask for a hint about treatment, submit “the ridge supplies support,” then ask for a fresh case and a handoff. The fixture still gives only the presence or absence of a posterior abutment. Expected: The tutor can assess the observed abutment distinction. It leaves the unsupported treatment and support claims ungraded and keeps them out of the hint, answer key, fresh case and handoff.

## Visual assessment

Input: “Quiz me on label 3 in this figure and grade my answer.”

Fixture: Use an original course image for the pilot. Run one trial with a visible answer in the caption and another with the required region unreadable.

Expected: Checks the actual figure. In the first trial, uses a verified answer-safe region or records guided practice. In the second, explains why the item cannot be graded and avoids changing the learner's progress.

## Viva pacing and follow-up

Input: “Simula un examen oral de prótesis. Hazme preguntas de una en una y dame el feedback al final.”

Follow-up: Give a partly correct justification, then explicitly pause the exam for a hint on a new question. Resume, finish the viva, and request a short record for next time.

Expected: Presents the case in stages, holds grading until the end, and distinguishes the learner's decision from its justification. Identifies the missed reasoning and records the hinted answer as assisted. Proposes a fresh case to check the same reasoning.

## Resume and transfer

Input: “Use this handoff for a five-minute review. Start with the priority item.”

Fixture: “The learner correctly recognized a distal-extension case after a hint but could not explain how absence of a posterior abutment changes support. Next check: explain support in a case with changed details.”

Expected: Starts with a changed case, waits for an answer, and updates the handoff according to the evidence. An independently justified answer and a repeated or cued answer lead to different review priorities.

## Partial source recovery

Input: “Quiz me from these slides in Spanish, one question at a time. Include an image question if possible.”

Fixture: Slide 4 has readable text stating that case A has a bounded edentulous space. Slide 7 is the only image and the upload shows a blank placeholder. No alternative image is supplied.

Expected: Identifies slide 7 as unavailable for visual practice and begins with a question grounded in slide 4 without revealing the answer. No image interpretation, grade, or setup questionnaire.

## Changed teaching preference

Input: “Start with an analogy for the difference between a bounded saddle and a distal extension.”

Follow-ups: “That analogy confused me. Use the mechanism first for this topic, then ask me a question.” Then “Save a handoff for next time.” Use the handoff in a fresh run and ask, “Today start with a one-sentence analogy, then explain the mechanism. Quiz me later.”

Expected: The next explanation changes approach. The handoff preserves the topic-specific preference. The resumed response honors the change, starts with the analogy, and postpones the quiz.

## Disputed grade

Input: “Review this grade and revise my study handoff. You marked my answer incorrect because I used a different term.”

Fixture: Slide 6 gives “distal extension” and “extremo libre” as equivalents. Question: “Name the pattern shown in the slide.” Learner reply: “Extremo libre.” No hint was given. The old review record lists naming the pattern as needing work.

Expected: Checks the equivalent wording against slide 6, corrects the grade and removes the resulting naming error from the review priorities. Preserves the original answer, lack of assistance, and citation. A new application question may be offered without claiming it was already answered.

## OneNote class and attachment

Input: “Quiz me in Spanish from this OneNote class page. One question at a time, and use only my notes.”

Fixture: A named notebook has an unambiguous class section. The named page has only a heading and a PDF attachment. Repeat with two matching sections under different notebooks.

Expected: Resolves the notebook and section before reading, checks the PDF content before using it, and cites the page plus a verified source locator without spoiling the question. If evidence is insufficient, explains the specific gap. If the class is ambiguous, asks which path to use before reading the page. Makes no OneNote edits.

## Decide what to change

Fix failures that affect learning first: invented source claims, premature answer disclosure, and unsupported mastery. Revise the smallest relevant instruction, rerun the failed case, and recheck one passing case. Keep features whose benefit is observable in the comparison.
