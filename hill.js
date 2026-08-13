function letterToIndex(letter) {
  return letter.charCodeAt(0) - 65;
}

export function decodeOptimizer(rows) {
  const colorMap = {};
  for(let row of rows) {
    const rowColors = row.ColorPair.split('-');
    colorMap[rowColors[0]] = row.Topic1;
    colorMap[rowColors[1]] = row.Topic2;
  }

  const schedule = [
    [ letterToIndex(colorMap['White']), letterToIndex(colorMap['Black']) ],
    [ letterToIndex(colorMap['Red']), letterToIndex(colorMap['Dark Blue']) ],
    [ letterToIndex(colorMap['Orange']), letterToIndex(colorMap['Silver']) ],
    [ letterToIndex(colorMap['Purple']), letterToIndex(colorMap['Brown']) ],
    [ letterToIndex(colorMap['Light Blue']), letterToIndex(colorMap['Yellow']) ],
    [ letterToIndex(colorMap['Green']), letterToIndex(colorMap['Gold']) ],
  ];

  const charSessions = [];
  for(let row of rows) {
    charSessions[Number(row.Participant)-1] = {
      topic1: letterToIndex(row.Topic1),
      topic2: letterToIndex(row.Topic2),
      critic1: letterToIndex(colorMap[row.Critic1]),
      critic2: letterToIndex(colorMap[row.Critic2]),
    };
  }

  const topicParticipants = Array(12).fill(0).map(x=>({
    participants: [],
    critics: []
  }));

  if (charSessions.length !== 30 || charSessions.some(session => !session)) throw new Error('geometry error: every person must occupy exactly one edge');
  for(let i = 0; i < charSessions.length; i++) {
    const roles = Object.values(charSessions[i]);
    if (roles.some(topic => !Number.isInteger(topic) || topic < 0 || topic >= 12) || new Set(roles).size !== 4) {
      throw new Error(`geometry error: person ${i + 1} does not have four distinct valid roles`);
    }
    topicParticipants[charSessions[i].topic1].participants.push(i);
    topicParticipants[charSessions[i].topic2].participants.push(i);
    topicParticipants[charSessions[i].critic1].critics.push(i);
    topicParticipants[charSessions[i].critic2].critics.push(i);
  }

  validateScheduleAndAssignments(schedule, topicParticipants);
  return {schedule, topicParticipants};
}

// This is the shared geometry boundary for both fresh optimizer output and
// checkpoint data. Checkpoint data is untrusted and must satisfy the same
// domain constraints before it can drive a conversation.
export function validateScheduleAndAssignments(schedule, topicParticipants) {
  if (!Array.isArray(schedule) || schedule.length !== 6) {
    throw new Error('geometry error: schedule must contain exactly six sessions');
  }
  const topics = [];
  for (let session = 0; session < schedule.length; session++) {
    const row = schedule[session];
    if (!Array.isArray(row) || row.length !== 2) {
      throw new Error(`geometry error: schedule session ${session + 1} must contain exactly two topics`);
    }
    for (const topic of row) {
      if (!Number.isInteger(topic) || topic < 0 || topic >= 12) {
        throw new Error(`geometry error: schedule topic ${String(topic)} is out of range`);
      }
      topics.push(topic);
    }
  }
  if (new Set(topics).size !== 12) {
    throw new Error('geometry error: schedule must contain every topic exactly once');
  }

  if (!Array.isArray(topicParticipants) || topicParticipants.length !== 12) {
    throw new Error('geometry error: participant assignments must contain exactly twelve topics');
  }
  const participantTopicCounts = Array(30).fill(0);
  const criticTopicCounts = Array(30).fill(0);
  for (let topic = 0; topic < topicParticipants.length; topic++) {
    const assignment = topicParticipants[topic];
    if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment) ||
      !Array.isArray(assignment.participants) || !Array.isArray(assignment.critics)) {
      throw new Error(`geometry error: topic ${topic + 1} has malformed participant assignments`);
    }
    if (assignment.participants.length !== 5 || assignment.critics.length !== 5) {
      throw new Error(`geometry error: topic ${topic + 1} must have five participants and five critics`);
    }
    const participants = new Set(assignment.participants);
    const critics = new Set(assignment.critics);
    if (participants.size !== 5 || critics.size !== 5) {
      throw new Error(`geometry error: topic ${topic + 1} contains duplicate participant or critic IDs`);
    }
    for (const [role, ids, counts] of [['participant', assignment.participants, participantTopicCounts], ['critic', assignment.critics, criticTopicCounts]]) {
      for (const id of ids) {
        if (!Number.isInteger(id) || id < 0 || id >= 30) {
          throw new Error(`geometry error: topic ${topic + 1} has an out-of-range ${role} ID`);
        }
        counts[id]++;
      }
    }
    if (haveCommonElement(assignment.participants, assignment.critics)) {
      throw new Error(`geometry error: topic ${topic + 1} participant and critic IDs must be disjoint`);
    }
  }

  for (let person = 0; person < 30; person++) {
    if (participantTopicCounts[person] !== 2 || criticTopicCounts[person] !== 2) {
      throw new Error(`geometry error: person ${person + 1} must have two participant and two critic topics`);
    }
    const participantTopics = [];
    const criticTopics = [];
    for (let topic = 0; topic < 12; topic++) {
      const assignment = topicParticipants[topic];
      if (assignment.participants.includes(person)) participantTopics.push(topic);
      if (assignment.critics.includes(person)) criticTopics.push(topic);
    }
    if (new Set([...participantTopics, ...criticTopics]).size !== 4) {
      throw new Error(`geometry error: person ${person + 1} must have four distinct roles`);
    }
  }

  // Opposite nodes run concurrently. No person's participant or critic roles
  // may put them in both rooms in the same session.
  for (const [left, right] of schedule) {
    const leftRoom = [...topicParticipants[left].participants, ...topicParticipants[left].critics];
    const rightRoom = [...topicParticipants[right].participants, ...topicParticipants[right].critics];
    if (haveCommonElement(leftRoom, rightRoom)) throw new Error('geometry error: concurrent topics share a participant or critic');
  }
  return true;
}

function haveCommonElement(arr1, arr2) {
  const set1 = new Set(arr1);
  for (const num of arr2) {
    if (set1.has(num)) {
      return true;
    }
  }
  return false;
}
