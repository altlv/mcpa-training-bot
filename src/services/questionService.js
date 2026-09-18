/**
 * Question Service
 * Loads and manages questions from JSON files
 */

const fs = require('fs');
const path = require('path');

class QuestionService {
  constructor() {
    this.questions = [];
    this.tags = new Set();
    this.questionsByTag = {};
    this.loaded = false;
  }

  /**
   * Load all questions from data/questions/ directory
   */
  loadQuestions() {
    // Reset first: the exam routes and the tests reload, and appending would duplicate the bank.
    this.questions = [];
    this.tags = new Set();
    this.questionsByTag = {};

    const questionsDir = path.join(__dirname, '../../data/questions');
    
    // Load all question files (both single-select and multi-select)
    const files = fs.readdirSync(questionsDir)
      .filter(f => f.endsWith('.json') && !f.includes('bank'));

    console.error(`📚 Loading questions from ${files.length} files...`);

    files.forEach(file => {
      const filePath = path.join(questionsDir, file);
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      
      if (data.questions && Array.isArray(data.questions)) {
        data.questions.forEach(q => {
          // Add chapter name from metadata
          q.chapterName = data.meta?.chapterName || `Chapter ${q.chapter}`;
          
          // Mark multi-select questions from -multi files
          if (file.includes('-multi') && q.type === 'mcq') {
            q.type = 'multi_select';
          }
          
          // Standardize: single `answer` → `answers` array
          if (!q.answers || !Array.isArray(q.answers)) {
            q.answers = q.answer ? [q.answer] : [];
          }
          
          this.questions.push(q);
          
          // Collect unique tags
          if (q.tags && Array.isArray(q.tags)) {
            q.tags.forEach(tag => {
              this.tags.add(tag);
              
              // Group questions by tag
              if (!this.questionsByTag[tag]) {
                this.questionsByTag[tag] = [];
              }
              this.questionsByTag[tag].push(q);
            });
          }
        });
      }
    });

    this.loaded = true;
    console.error(`✅ Loaded ${this.questions.length} questions with ${this.tags.size} unique tags`);
    
    return {
      totalQuestions: this.questions.length,
      totalTags: this.tags.size
    };
  }

  /**
   * Get all available tags with question counts
   */
  getTags() {
    const tagsArray = Array.from(this.tags).sort();
    return tagsArray.map(tag => ({
      name: tag,
      count: this.questionsByTag[tag]?.length || 0
    }));
  }

  /**
   * The curated study topics (data/topics.json), each with the questions it covers.
   *
   * Tags stay fine-grained because search needs that precision; a learner choosing what to
   * study does not - most tags name a single question. A topic is a named group of tags,
   * and every tag in the bank belongs to exactly one (asserted in test/data-integrity.test.js).
   */
  getTopics() {
    return this.loadTopics().map(topic => ({
      id: topic.id,
      label: topic.label,
      domain: topic.domain,
      blurb: topic.blurb || '',
      count: this.getQuestionsByTopics([topic.id]).length
    }));
  }

  /** Raw topic definitions, read once. */
  loadTopics() {
    if (!this.topics) {
      const file = path.join(__dirname, '../../data/topics.json');
      this.topics = JSON.parse(fs.readFileSync(file, 'utf8')).topics;
    }
    return this.topics;
  }

  /** tag -> topic id, for scoring and for the "which topic was this" lookup. */
  getTopicIdForTag(tag) {
    if (!this.tagToTopic) {
      this.tagToTopic = new Map();
      for (const topic of this.loadTopics()) {
        for (const tag of topic.tags) this.tagToTopic.set(tag, topic.id);
      }
    }
    return this.tagToTopic.get(tag) || null;
  }

  /**
   * Questions belonging to the given topics - the union of their tags.
   * An unknown topic id contributes nothing rather than throwing: the picker and the API
   * both validate first, and a silent empty set is easier to diagnose than a 500.
   */
  getQuestionsByTopics(topicIds, limit = 0) {
    const wanted = new Set(topicIds);
    const tags = [];
    for (const topic of this.loadTopics()) {
      if (wanted.has(topic.id)) tags.push(...topic.tags);
    }
    return this.getQuestionsByTags(tags, limit);
  }

  /**
   * Get questions filtered by tags
   * @param {string[]} selectedTags - Tags to include
   * @param {number} limit - Max questions to return (0 = all)
   */
  getQuestionsByTags(selectedTags, limit = 0) {
    // Collect unique question IDs from selected tags
    const questionIds = new Set();
    const filteredQuestions = [];

    selectedTags.forEach(tag => {
      const questions = this.questionsByTag[tag] || [];
      questions.forEach(q => {
        if (!questionIds.has(q.id)) {
          questionIds.add(q.id);
          filteredQuestions.push(q);
        }
      });
    });

    // Apply limit
    if (limit > 0 && filteredQuestions.length > limit) {
      return filteredQuestions.slice(0, limit);
    }

    return filteredQuestions;
  }

  /**
   * Get a single question by ID
   */
  getQuestionById(id) {
    return this.questions.find(q => q.id === id) || null;
  }

  /**
   * Get all loaded questions
   */
  getAllQuestions() {
    return this.questions;
  }

  /**
   * Get total question count
   */
  getTotalCount() {
    return this.questions.length;
  }

  /**
   * Prepare questions for quiz (standardize answers, strip explanations)
   * Options are already A,B,C,D in JSON — no re-assignment needed
   */
  prepareQuizQuestions(questions) {
    return questions.map(q => {
      // Standardize: convert single `answer` to `answers` array
      let correctLetters = [];
      if (q.answers && Array.isArray(q.answers)) {
        correctLetters = [...q.answers];
      } else if (q.answer) {
        correctLetters = [q.answer];
      }

      return {
        id: q.id,
        chapter: q.chapter,
        chapterName: q.chapterName,
        type: q.type,
        difficulty: q.difficulty,
        question: q.question,
        options: q.options.map(o => ({ letter: o.letter, text: o.text })),
        correctAnswers: correctLetters,
        explanation: q.explanation,
        tags: q.tags
      };
    });
  }

  /**
   * Score answers
   * @param {Object} questions - Quiz questions with correctAnswers
   * @param {Object} userAnswers - { questionId: "A" or ["A", "C"] }
   */
  scoreAnswers(questions, userAnswers) {
    let correct = 0;
    const results = [];

    questions.forEach(q => {
      const userAnswer = userAnswers[q.id];
      const correctAnswers = q.correctAnswers.sort().join(',');
      const userAnswerStr = Array.isArray(userAnswer) 
        ? userAnswer.sort().join(',') 
        : (userAnswer || '');

      const isCorrect = correctAnswers === userAnswerStr;
      if (isCorrect) correct++;

      // Get options with correctness markers
      const optionsWithMarkers = q.options.map(opt => ({
        letter: opt.letter,
        text: opt.text,
        isCorrect: correctAnswers.includes(opt.letter)
      }));

      results.push({
        questionId: q.id,
        question: q.question,
        type: q.type,
        tags: q.tags || [],
        yourAnswer: userAnswer,
        correctAnswer: q.correctAnswers.length === 1 ? q.correctAnswers[0] : q.correctAnswers,
        isCorrect: isCorrect,
        explanation: q.explanation,
        options: optionsWithMarkers
      });
    });

    return {
      score: correct,
      total: questions.length,
      percentage: Math.round((correct / questions.length) * 100),
      results: results
    };
  }
}

// Singleton instance
const questionService = new QuestionService();

module.exports = questionService;
